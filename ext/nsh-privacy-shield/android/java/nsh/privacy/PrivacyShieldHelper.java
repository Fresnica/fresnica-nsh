package nsh.privacy;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.PersistableBundle;
import android.util.Log;
import android.view.Window;
import android.view.WindowManager;

public final class PrivacyShieldHelper {
    private static final String TAG = "FresnicaPrivacy";

    private PrivacyShieldHelper() {}

    public static void setScreenCaptureProtected(final Activity activity, final boolean enabled) {
        if (activity == null) return;
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Window w = activity.getWindow();
                    if (w == null) return;
                    if (enabled) {
                        w.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    } else {
                        w.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    }
                    Log.i(TAG, "FLAG_SECURE updated -> " + enabled);
                } catch (Throwable t) {
                    Log.e(TAG, "FLAG_SECURE failed", t);
                }
            }
        });
    }

    public static boolean copySensitiveText(final Context context, final String text) {
        if (context == null || text == null) return false;
        ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm == null) return false;
        ClipData clip = ClipData.newPlainText("", text);
        if (Build.VERSION.SDK_INT >= 33) {
            PersistableBundle extras = new PersistableBundle();
            extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
            clip.getDescription().setExtras(extras);
        }
        cm.setPrimaryClip(clip);
        return true;
    }
}
