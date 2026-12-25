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
                    watchClipboardFocus(w.getDecorView());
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

    private static String owned;
    // Only retain the application context. A failed read while unfocused
    // cannot tell an empty clipboard from a still-owned sensitive clip.
    private static Context pendingClear;
    private static final android.view.ViewTreeObserver.OnWindowFocusChangeListener focusListener =
            focused -> { if (focused) retryPendingClear(); };

    static void watchClipboardFocus(android.view.View view) {
        android.view.ViewTreeObserver observer = view.getViewTreeObserver();
        if (!observer.isAlive()) return;
        observer.removeOnWindowFocusChangeListener(focusListener);
        observer.addOnWindowFocusChangeListener(focusListener);
    }

    private static synchronized void retryPendingClear() {
        if (pendingClear != null) clearSensitiveClipboard(pendingClear);
    }

    private static final android.os.Handler timer = new android.os.Handler(android.os.Looper.getMainLooper());

    public static synchronized boolean copySensitiveText(final Context context, final String text) {
        if (context == null || text == null || text.isEmpty() || Build.VERSION.SDK_INT < 24) return false;
        ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm == null) return false;
        final String token = java.util.UUID.randomUUID().toString();
        ClipData clip = ClipData.newPlainText(token, text);
        PersistableBundle extras = new PersistableBundle();
        extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
        clip.getDescription().setExtras(extras);
        cm.setPrimaryClip(clip);
        pendingClear = null;
        owned = token;
        timer.postDelayed(() -> expire(context, token), 30000);
        return true;
    }

    private static synchronized void expire(Context context, String token) {
        if (token.equals(owned)) clearSensitiveClipboard(context);
    }

    public static synchronized boolean clearSensitiveClipboard(Context context) {
        if (owned == null) return false;
        pendingClear = context.getApplicationContext();
        try {
            ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) return false;
            android.content.ClipDescription description = cm.getPrimaryClipDescription();
            if (description == null) return false;
            if (owned.equals(description.getLabel())) {
                if (Build.VERSION.SDK_INT >= 28) cm.clearPrimaryClip();
                else cm.setPrimaryClip(ClipData.newPlainText("", ""));
            }
            pendingClear = null;
            owned = null;
            return true;
        } catch (RuntimeException denied) {
            return false;
        }
    }
}
