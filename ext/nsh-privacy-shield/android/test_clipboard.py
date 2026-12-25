"""Exercise the packaged helper with simulated Android focus. No device required."""
from pathlib import Path
import subprocess
import tempfile
import zipfile

STUBS = {
    "android.app.Activity": "",
    "android.content.Context": """
        public static final String CLIPBOARD_SERVICE="clipboard";
        public ClipboardManager cm=new ClipboardManager();
        public Object getSystemService(String name){return cm;}
        public Context getApplicationContext(){return this;}
    """,
    "android.content.ClipboardManager": """
        public ClipData data;
        public boolean focused=true;
        public void setPrimaryClip(ClipData d){data=d;}
        public void clearPrimaryClip(){data=null;}
        public ClipDescription getPrimaryClipDescription(){
            return focused && data!=null ? data.getDescription():null;
        }
    """,
    "android.content.ClipData": """
        ClipDescription desc=new ClipDescription();
        public static ClipData newPlainText(CharSequence label,CharSequence text){
            ClipData c=new ClipData(); c.desc.label=label; return c;
        }
        public ClipDescription getDescription(){return desc;}
    """,
    "android.content.ClipDescription": """
        CharSequence label;
        public CharSequence getLabel(){return label;}
        public void setExtras(android.os.PersistableBundle b){}
    """,
    "android.os.PersistableBundle": "public void putBoolean(String key,boolean b){}",
    "android.os.Build": "public static class VERSION{public static int SDK_INT=31;}",
    "android.os.Looper": "public static Looper getMainLooper(){return new Looper();}",
    "android.os.Handler": """
        public Handler(Looper l){}
        public static Runnable expiry;
        public boolean postDelayed(Runnable r,long ms){assert ms==30000;expiry=r;return true;}
    """,
    "android.view.View": """
        public ViewTreeObserver observer=new ViewTreeObserver();
        public ViewTreeObserver getViewTreeObserver(){return observer;}
    """,
    "android.view.ViewTreeObserver": """
        public interface OnWindowFocusChangeListener{void onWindowFocusChanged(boolean focused);}
        public OnWindowFocusChangeListener listener;
        public boolean isAlive(){return true;}
        public void addOnWindowFocusChangeListener(OnWindowFocusChangeListener l){listener=l;}
        public void removeOnWindowFocusChangeListener(OnWindowFocusChangeListener l){if(listener==l)listener=null;}
    """,
}

VERIFY = """
package nsh.privacy;
import android.content.*;
import android.os.Handler;
import android.view.View;

public class Verify {
    public static void main(String[] args) {
        Context c=new Context();
        View v=new View();
        PrivacyShieldHelper.watchClipboardFocus(v);
        for(String mode:new String[]{"foreground","background","expired","other","recopy"}){
            assert PrivacyShieldHelper.copySensitiveText(c,"synthetic");
            Runnable expire=Handler.expiry;
            ClipData first=c.cm.data;
            v.observer.listener.onWindowFocusChanged(true);
            assert c.cm.data==first;
            if(mode.equals("foreground")){
                expire.run();
                assert c.cm.data==null;
                continue;
            }
            c.cm.focused=false;
            assert !PrivacyShieldHelper.clearSensitiveClipboard(c);
            if(!mode.equals("background"))expire.run();
            assert c.cm.data==first;
            if(mode.equals("other"))c.cm.setPrimaryClip(ClipData.newPlainText("user","other"));
            c.cm.focused=true;
            if(mode.equals("recopy"))assert PrivacyShieldHelper.copySensitiveText(c,"new");
            ClipData latest=c.cm.data;
            v.observer.listener.onWindowFocusChanged(true);
            expire.run();
            if(mode.equals("recopy") || mode.equals("other"))assert c.cm.data==latest;
            else assert c.cm.data==null;
        }
        System.out.println("5 simulated clipboard cases passed");
    }
}
"""

if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        with zipfile.ZipFile(Path(__file__).with_name("nsh-privacy-shield.aar")) as aar:
            aar.extract("classes.jar", root)
        for name, body in STUBS.items():
            package, cls = name.rsplit(".", 1)
            path = root / (name.replace(".", "/") + ".java")
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text(f"package {package}; public class {cls} {{{body}}}")
        (root / "Verify.java").write_text(VERIFY)
        subprocess.run(["javac", "-cp", "classes.jar", "-d", ".", *root.rglob("*.java")], cwd=root, check=True)
        subprocess.run(["java", "-ea", "-cp", ".:classes.jar", "nsh.privacy.Verify"], cwd=root, check=True)
