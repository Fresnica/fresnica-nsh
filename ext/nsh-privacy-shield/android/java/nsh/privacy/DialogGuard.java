package nsh.privacy;

import android.app.Activity;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.view.WindowManager;
import java.lang.ref.WeakReference;
import java.util.WeakHashMap;

/** Marks the exact window that hosts an NSH sheet. Never clear this flag on dismissal:
 * its window disappears, and the Activity retains its independent privacy setting. */
public final class DialogGuard implements View.OnAttachStateChangeListener, ViewTreeObserver.OnPreDrawListener {
    private static final WeakHashMap<View, WeakReference<DialogGuard>> guards = new WeakHashMap<>();
    private final View anchor;
    private final WeakReference<Activity> owner;
    private View root;
    private boolean protectedBefore;
    private boolean waitForRelayout;

    private DialogGuard(Activity activity, View view) {
        owner = new WeakReference<>(activity);
        anchor = view;
    }

    public static boolean install(Activity activity, View view) {
        if (Looper.myLooper() != Looper.getMainLooper() || activity == null || view == null ||
                !view.isAttachedToWindow() || view.getRootView() == activity.getWindow().getDecorView()) return false;
        WeakReference<DialogGuard> ref = guards.get(view);
        DialogGuard guard = ref == null ? null : ref.get();
        if (guard == null) {
            guard = new DialogGuard(activity, view);
            guards.put(view, new WeakReference<>(guard));
            view.addOnAttachStateChangeListener(guard);
            guard.observe();
            PrivacyShieldHelper.watchClipboardFocus(activity.getWindow().getDecorView());
            PrivacyShieldHelper.watchClipboardFocus(view.getRootView());
        }
        int state = guard.secure();
        if (state != 0) guard.protectedBefore = true;
        return state != 0;
    }

    private void observe() {
        root = anchor.getRootView();
        root.getViewTreeObserver().addOnPreDrawListener(this);
    }

    // 0: unavailable; 1: already protected; 2: newly requested, wait for relayout.
    private int secure() {
        if (root == null || !anchor.isAttachedToWindow() || root != anchor.getRootView()) return 0;
        Activity activity = owner.get();
        if (activity != null && activity.getWindow().getDecorView() == root) return 0;
        ViewGroup.LayoutParams layout = root.getLayoutParams();
        if (!(layout instanceof WindowManager.LayoutParams)) return 0;
        WindowManager.LayoutParams params = (WindowManager.LayoutParams) layout;
        if ((params.flags & WindowManager.LayoutParams.FLAG_SECURE) != 0) return 1;
        WindowManager wm = root.getContext().getSystemService(WindowManager.class);
        if (wm == null) return 0;
        int oldFlags = params.flags;
        try {
            params.flags = oldFlags | WindowManager.LayoutParams.FLAG_SECURE;
            wm.updateViewLayout(root, params);
            waitForRelayout = true;
            root.postInvalidateOnAnimation();
            return 2;
        } catch (RuntimeException failure) {
            params.flags = oldFlags;
            return 0;
        }
    }

    @Override public boolean onPreDraw() {
        int state = secure();
        // updateViewLayout inside a traversal can take effect in the next frame.
        if (waitForRelayout) {
            waitForRelayout = false;
            root.postInvalidateOnAnimation();
            return false;
        }
        // Until first confirmation, TS only mounts the harmless placeholder.
        return state == 1 || !protectedBefore;
    }

    @Override public void onViewAttachedToWindow(View v) {
        observe();
        secure();
    }

    @Override public void onViewDetachedFromWindow(View v) {
        if (root != null && root.getViewTreeObserver().isAlive()) root.getViewTreeObserver().removeOnPreDrawListener(this);
        root = null;
    }
}
