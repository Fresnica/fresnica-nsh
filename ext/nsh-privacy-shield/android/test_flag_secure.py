"""Verify PrivacyShieldHelper.setScreenCaptureProtected window FLAG_SECURE readback and generation cancellation on packaged AAR."""
from pathlib import Path
import subprocess
import tempfile
import zipfile

STUBS = {
    "android.app.Activity": """
        public boolean finishing = false;
        public boolean destroyed = false;
        public android.view.Window window;
        public boolean runOnUiThreadInline = true;
        public java.util.List<Runnable> deferredQueue = new java.util.ArrayList<>();
        public boolean isFinishing() { return finishing; }
        public boolean isDestroyed() { return destroyed; }
        public android.view.Window getWindow() { return window; }
        public void runOnUiThread(Runnable r) {
            if (runOnUiThreadInline) r.run();
            else deferredQueue.add(r);
        }
    """,
    "android.content.Context": """
        public static final String CLIPBOARD_SERVICE = "clipboard";
        public Object getSystemService(String name) { return null; }
        public Context getApplicationContext() { return this; }
    """,
    "android.content.ClipboardManager": "",
    "android.content.ClipData": "",
    "android.content.ClipDescription": "",
    "android.os.Build": "public static class VERSION { public static int SDK_INT = 35; }",
    "android.os.Looper": """
        private static final Looper MAIN = new Looper();
        public static boolean onMain = true;
        public static Looper getMainLooper() { return MAIN; }
        public static Looper myLooper() { return onMain ? MAIN : null; }
    """,
    "android.os.Handler": """
        public Handler(Looper l) {}
        public boolean postDelayed(Runnable r, long ms) { return true; }
    """,
    "android.os.PersistableBundle": "",
    "android.util.Log": """
        public static int i(String t, String m) { return 0; }
        public static int e(String t, String m) { return 0; }
        public static int e(String t, String m, Throwable e) { return 0; }
    """,
    "android.view.View": """
        public ViewTreeObserver observer = new ViewTreeObserver();
        public ViewTreeObserver getViewTreeObserver() { return observer; }
    """,
    "android.view.ViewTreeObserver": """
        public interface OnWindowFocusChangeListener { void onWindowFocusChanged(boolean focused); }
        public boolean isAlive() { return true; }
        public void addOnWindowFocusChangeListener(OnWindowFocusChangeListener l) {}
        public void removeOnWindowFocusChangeListener(OnWindowFocusChangeListener l) {}
    """,
    "android.view.WindowManager": """
        public static class LayoutParams {
            public static final int FLAG_SECURE = 0x00002000;
            public int flags = 0;
        }
    """,
    "android.view.Window": """
        public WindowManager.LayoutParams attrs = new WindowManager.LayoutParams();
        public View decor = new View();
        public boolean ignoreFlagMutations = false;
        public boolean throwOnMutation = false;
        public View getDecorView() { return decor; }
        public void addFlags(int f) {
            if (throwOnMutation) throw new RuntimeException("window mutation rejected");
            if (!ignoreFlagMutations) attrs.flags |= f;
        }
        public void clearFlags(int f) {
            if (throwOnMutation) throw new RuntimeException("window mutation rejected");
            if (!ignoreFlagMutations) attrs.flags &= ~f;
        }
        public WindowManager.LayoutParams getAttributes() { return attrs; }
    """,
}

VERIFY = """
package nsh.privacy;
import android.app.Activity;
import android.os.Looper;
import android.view.Window;
import android.view.WindowManager;

public class VerifyFlagSecure {
    public static void main(String[] args) {
        PrivacyShieldHelper.setUiConfirmTimeoutMsForTest(30L);

        // 1. Null activity / null window MUST fail closed (false)
        assert !PrivacyShieldHelper.setScreenCaptureProtected(null, true);
        Activity a = new Activity();
        assert !PrivacyShieldHelper.setScreenCaptureProtected(a, true);

        // 2. Normal window: FLAG_SECURE added & read back -> true; cleared & read back -> true
        Window w = new Window();
        a.window = w;
        assert PrivacyShieldHelper.setScreenCaptureProtected(a, true);
        assert (w.attrs.flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
        assert PrivacyShieldHelper.setScreenCaptureProtected(a, false);
        assert (w.attrs.flags & WindowManager.LayoutParams.FLAG_SECURE) == 0;

        // 3. Background thread dispatch synchronously waits and confirms window flag
        Looper.onMain = false;
        assert PrivacyShieldHelper.setScreenCaptureProtected(a, true);
        assert (w.attrs.flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;

        // 4. Delayed clear after timeout MUST NOT clear FLAG_SECURE on the Window!
        a.runOnUiThreadInline = false;
        a.deferredQueue.clear();
        assert !PrivacyShieldHelper.setScreenCaptureProtected(a, false);
        assert a.deferredQueue.size() == 1;
        // Now the stale delayed clear runnable executes late: FLAG_SECURE MUST remain set!
        a.deferredQueue.remove(0).run();
        assert (w.attrs.flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;

        // 5. Superseded generation: stale clear queued before a newer protect MUST NOT clear FLAG_SECURE!
        assert !PrivacyShieldHelper.setScreenCaptureProtected(a, false);
        Runnable staleClear = a.deferredQueue.remove(0);
        a.runOnUiThreadInline = true;
        assert PrivacyShieldHelper.setScreenCaptureProtected(a, true);
        staleClear.run();
        assert (w.attrs.flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
        Looper.onMain = true;

        // 6. Silent no-op window (flag did NOT stick) MUST return false
        w.attrs.flags = 0;
        w.ignoreFlagMutations = true;
        assert !PrivacyShieldHelper.setScreenCaptureProtected(a, true);

        // 7. Throwing window MUST return false
        w.ignoreFlagMutations = false;
        w.throwOnMutation = true;
        assert !PrivacyShieldHelper.setScreenCaptureProtected(a, true);

        // 8. Finishing or destroyed activity MUST return false
        w.throwOnMutation = false;
        a.finishing = true;
        assert !PrivacyShieldHelper.setScreenCaptureProtected(a, true);

        System.out.println("8 FLAG_SECURE window confirmation and stale-callback cancellation cases passed");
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
        (root / "VerifyFlagSecure.java").write_text(VERIFY)
        subprocess.run(["javac", "-cp", "classes.jar", "-d", ".", *root.rglob("*.java")], cwd=root, check=True)
        subprocess.run(["java", "-ea", "-cp", ".:classes.jar", "nsh.privacy.VerifyFlagSecure"], cwd=root, check=True)
