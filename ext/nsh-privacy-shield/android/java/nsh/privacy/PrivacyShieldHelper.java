package nsh.privacy;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Looper;
import android.os.PersistableBundle;
import android.util.Log;
import android.view.Window;
import android.view.WindowManager;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

public final class PrivacyShieldHelper {
    private static final String TAG = "FresnicaPrivacy";
    private static long uiConfirmTimeoutMs = 2000L;
    private static final Object FLAG_LOCK = new Object();
    private static long flagGeneration = 0L;

    private PrivacyShieldHelper() {}

    static void setUiConfirmTimeoutMsForTest(long timeoutMs) {
        synchronized (FLAG_LOCK) {
            uiConfirmTimeoutMs = timeoutMs > 0 ? timeoutMs : 2000L;
        }
    }

    private static boolean applyFlagSecureLocked(
            final Activity activity,
            final boolean enabled,
            final long opGeneration,
            final AtomicBoolean cancelled) {
        if (cancelled.get() || flagGeneration != opGeneration) {
            return false;
        }
        try {
            if (activity.isFinishing() || activity.isDestroyed()) return false;
            Window w = activity.getWindow();
            if (w == null) return false;
            if (w.getDecorView() != null) {
                watchClipboardFocus(w.getDecorView());
            }
            if (enabled) {
                w.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            } else {
                w.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }
            WindowManager.LayoutParams attrs = w.getAttributes();
            if (attrs == null) return false;
            boolean actual = (attrs.flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
            if (actual != enabled) {
                Log.e(TAG, "FLAG_SECURE readback mismatch: expected=" + enabled + " actual=" + actual);
                return false;
            }
            Log.i(TAG, "FLAG_SECURE confirmed -> " + actual);
            return true;
        } catch (Throwable t) {
            Log.e(TAG, "FLAG_SECURE failed", t);
            return false;
        }
    }

    public static boolean setScreenCaptureProtected(final Activity activity, final boolean enabled) {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            synchronized (FLAG_LOCK) {
                flagGeneration += 1L;
            }
            return false;
        }
        final long opGeneration;
        final long timeoutMs;
        synchronized (FLAG_LOCK) {
            flagGeneration += 1L;
            opGeneration = flagGeneration;
            timeoutMs = uiConfirmTimeoutMs;
        }
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        if (Looper.myLooper() == Looper.getMainLooper()) {
            synchronized (FLAG_LOCK) {
                return applyFlagSecureLocked(activity, enabled, opGeneration, cancelled);
            }
        }
        final AtomicBoolean confirmed = new AtomicBoolean(false);
        final CountDownLatch latch = new CountDownLatch(1);
        try {
            activity.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        synchronized (FLAG_LOCK) {
                            if (cancelled.get() || flagGeneration != opGeneration) {
                                return;
                            }
                            confirmed.set(applyFlagSecureLocked(activity, enabled, opGeneration, cancelled));
                        }
                    } finally {
                        latch.countDown();
                    }
                }
            });
            boolean completed = latch.await(timeoutMs, TimeUnit.MILLISECONDS);
            synchronized (FLAG_LOCK) {
                if (!completed) {
                    cancelled.set(true);
                    if (flagGeneration == opGeneration) {
                        flagGeneration += 1L;
                    }
                    Log.e(TAG, "FLAG_SECURE confirmation timed out; invalidated generation " + opGeneration);
                    return false;
                }
                if (flagGeneration != opGeneration) {
                    return false;
                }
                return confirmed.get();
            }
        } catch (Throwable t) {
            synchronized (FLAG_LOCK) {
                cancelled.set(true);
                if (flagGeneration == opGeneration) {
                    flagGeneration += 1L;
                }
            }
            Log.e(TAG, "FLAG_SECURE dispatch failed", t);
            return false;
        }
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
