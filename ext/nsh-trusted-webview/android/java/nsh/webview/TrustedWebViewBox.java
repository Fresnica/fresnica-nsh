package nsh.webview;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.ContextWrapper;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.BiConsumer;

/**
 * Trusted main-document HTTPS WebView for Fresnica NSH on Android.
 *
 * <p>Implements docs/TRUSTED_WEBVIEW_CONTRACT.md:
 * <ul>
 *   <li>Uses AndroidX WebKit {@code WebViewCompat.addWebMessageListener} when supported;
 *       NEVER falls back to legacy {@code addJavascriptInterface}.</li>
 *   <li>Validates native {@code isMainFrame == true} and canonical HTTPS {@code sourceOrigin}
 *       from Chromium's verified callback (never from JS payload or {@code view.getUrl()}).</li>
 *   <li>Stores bounded (max 128) opaque one-shot {@code JavaScriptReplyProxy} leases bound to
 *       {@code (viewId, documentGeneration, canonicalOrigin)}.</li>
 *   <li>Retires all leases on main-document transitions, reload, navigation, renderer loss,
 *       explicit retirement, or teardown.</li>
 *   <li>Uses {@code SystemClock.elapsedRealtime()} for monotonic timestamps.</li>
 * </ul>
 */
public final class TrustedWebViewBox {
    private static final String TAG = "FresnicaTrustedWebView";
    private static final String JS_OBJECT_NAME = "__fresnicaTrusted";
    private static final String NOTIFICATION_CHANNEL_ID = "dapp_local";
    private static final String NOTIFICATION_TAG = "dapp-local";
    private static final int MAX_LEASES = 128;
    private static final int MAX_MESSAGE_BYTES = 65536;
    private static final Object NOTIFY_LOCK = new Object();
    private static long nextNotificationAtMs = 0L;

    /** Read-only monotonic clock metadata matching ref-mobile RNCWebView$FresnicaNotificationClock. Never a message bridge. */
    public static final class FresnicaNotificationClock {
        @JavascriptInterface
        public double now() {
            return (double) SystemClock.elapsedRealtime();
        }
    }

    private static final class Lease {
        final String leaseId;
        final long generation;
        final String origin;
        final JavaScriptReplyProxy replyProxy;

        Lease(String leaseId, long generation, String origin, JavaScriptReplyProxy replyProxy) {
            this.leaseId = leaseId;
            this.generation = generation;
            this.origin = origin;
            this.replyProxy = replyProxy;
        }
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final BiConsumer<String, String> emitter;
    private final long viewId;
    private final FrameLayout container;
    private final WebView webView;
    private final boolean trustedChannelAvailable;
    private final boolean documentStartSupported;

    private final Object lock = new Object();
    private final Map<String, Lease> leases = new HashMap<>();
    private long documentGeneration = 1L;
    private long nextLeaseSeq = 0L;
    private boolean destroyed = false;
    private String currentCommittedOrigin = "";
    private String lastRequestedUrl = "";
    private String allowedOrigin = "";
    private boolean listenerRegistered = false;
    private String injectedScript = "";
    private ScriptHandler documentStartHandler = null;

    @SuppressLint("SetJavaScriptEnabled")
    public TrustedWebViewBox(Context context, BiConsumer<String, String> emitter, long viewId) {
        this.emitter = emitter;
        this.viewId = viewId;
        this.container = new FrameLayout(context);
        this.webView = new WebView(context);
        this.webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        this.webView.addJavascriptInterface(new FresnicaNotificationClock(), "FresnicaNotificationClock");
        this.container.addView(this.webView);

        WebSettings settings = this.webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMediaPlaybackRequiresUserGesture(true);

        boolean listenerSupported = false;
        boolean docStartSupported = false;
        try {
            listenerSupported = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
            docStartSupported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
        } catch (Throwable t) {
            Log.w(TAG, "WebViewFeature probe failed: " + t.getMessage());
        }
        this.trustedChannelAvailable = listenerSupported;
        this.documentStartSupported = docStartSupported;
        Log.i(TAG, "init viewId=" + viewId
                + " WEB_MESSAGE_LISTENER=" + listenerSupported
                + " DOCUMENT_START_SCRIPT=" + docStartSupported);

        // WebMessageListener and DocumentStartScript are registered dynamically per exact canonical HTTPS allowedOrigin.

        this.webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onReceivedTitle(WebView view, String title) {
                emitNavigation(view, view.getUrl(), title, false);
            }
        });

        this.webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                if (uri == null) return true;
                String scheme = uri.getScheme();
                if (scheme == null || !"https".equalsIgnoreCase(scheme)) {
                    if (request.isForMainFrame()) {
                        emitError("ERR_BLOCKED_SCHEME", "Blocked non-HTTPS navigation: " + scheme);
                    }
                    return true;
                }
                if (request.isForMainFrame()) {
                    retireLeasesInternal("main_frame_navigation");
                }
                return false;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                retireLeasesInternal("page_started");
                String canonical = canonicalHttpsOrigin(url != null ? Uri.parse(url) : null);
                synchronized (lock) {
                    currentCommittedOrigin = canonical != null ? canonical : "";
                }
                emitLoadEvent("loadStart", url != null ? url : "");
                emitNavigation(view, url, view.getTitle(), true);
                injectCurrentScriptIfHttps(view, url);
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                String canonical = canonicalHttpsOrigin(url != null ? Uri.parse(url) : null);
                synchronized (lock) {
                    String nextOrigin = canonical != null ? canonical : "";
                    if (!nextOrigin.equals(currentCommittedOrigin)) {
                        retireLeasesLocked("commit_origin_changed");
                        currentCommittedOrigin = nextOrigin;
                    }
                }
                emitNavigation(view, url, view.getTitle(), false);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                injectCurrentScriptIfHttps(view, url);
                emitLoadEvent("loadEnd", url != null ? url : "");
                emitNavigation(view, url, view.getTitle(), false);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    String msg = error != null && error.getDescription() != null
                            ? error.getDescription().toString()
                            : "WebView load error";
                    emitError("ERR_LOAD_FAILED", msg);
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                retireLeasesInternal("render_process_gone");
                emitError("ERR_RENDER_PROCESS_GONE", "WebView renderer process terminated");
                return true;
            }
        });

        emitReady();
    }

    public static boolean isWebMessageListenerSupported() {
        try {
            return WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
        } catch (Throwable t) {
            return false;
        }
    }

    public static long monotonicNowMs() {
        return SystemClock.elapsedRealtime();
    }

    private static Activity unwrapActivity(Context ctx) {
        Context cur = ctx;
        int depth = 0;
        while (cur instanceof ContextWrapper && depth < 8) {
            if (cur instanceof Activity) return (Activity) cur;
            cur = ((ContextWrapper) cur).getBaseContext();
            depth++;
        }
        return (cur instanceof Activity) ? (Activity) cur : null;
    }

    /**
     * Delivers a local OS notification for a verified, user-approved dApp request,
     * mirroring ref-mobile DappNotificationModule.kt (5s monotonic window, 10s rate limit,
     * foreground/focus gate, VISIBILITY_SECRET, exact re-check before notify).
     */
    public static boolean showNotification(
            Context context,
            String origin,
            String title,
            String body,
            long expiresAtMs) {
        if (context == null || origin == null || title == null || body == null) return false;
        String canonicalOrigin = canonicalHttpsOrigin(Uri.parse(origin));
        if (canonicalOrigin == null) return false;
        String trimmedTitle = title.trim();
        String trimmedBody = body.trim();
        if (trimmedTitle.isEmpty() || title.length() > 64 || trimmedBody.isEmpty() || body.length() > 256) {
            return false;
        }
        Activity activity = unwrapActivity(context);
        if (activity == null || activity.isFinishing() || activity.isDestroyed() || !activity.hasWindowFocus()) {
            return false;
        }
        long now = SystemClock.elapsedRealtime();
        long remainingMs = expiresAtMs - now;
        if (remainingMs <= 0L || remainingMs > 5_000L) {
            return false;
        }
        synchronized (NOTIFY_LOCK) {
            if (now < nextNotificationAtMs) {
                return false;
            }
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return false;
            try {
                if (!manager.areNotificationsEnabled()) return false;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    NotificationChannel ch = new NotificationChannel(
                            NOTIFICATION_CHANNEL_ID,
                            "dApp Notifications",
                            NotificationManager.IMPORTANCE_DEFAULT);
                    manager.createNotificationChannel(ch);
                    NotificationChannel live = manager.getNotificationChannel(NOTIFICATION_CHANNEL_ID);
                    if (live != null && live.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                        return false;
                    }
                }
                Notification.Builder builder = new Notification.Builder(context, NOTIFICATION_CHANNEL_ID);
                Notification notification = builder
                        .setSmallIcon(android.R.drawable.ic_dialog_info)
                        .setContentTitle(title)
                        .setContentText(body)
                        .setSubText(canonicalOrigin)
                        .setVisibility(Notification.VISIBILITY_SECRET)
                        .setOnlyAlertOnce(true)
                        .build();
                if (activity.isFinishing() || activity.isDestroyed() || !activity.hasWindowFocus()) {
                    return false;
                }
                if (SystemClock.elapsedRealtime() >= expiresAtMs) {
                    return false;
                }
                manager.notify(NOTIFICATION_TAG, 1, notification);
                nextNotificationAtMs = SystemClock.elapsedRealtime() + 10_000L;
                Log.i(TAG, "dappNotification delivered origin=" + canonicalOrigin);
                return true;
            } catch (RuntimeException e) {
                Log.w(TAG, "dappNotification failed: " + e.getMessage());
                return false;
            }
        }
    }

    public View view() {
        return container;
    }

    public void setAllowedOrigin(final String originRaw) {
        final String canonical = originRaw != null && !originRaw.isEmpty()
                ? canonicalHttpsOrigin(Uri.parse(originRaw))
                : null;
        final String next = canonical != null ? canonical : "";
        mainHandler.post(() -> {
            synchronized (lock) {
                if (destroyed) return;
                if (next.equals(allowedOrigin)) return;
                allowedOrigin = next;
                retireLeasesLocked("allowed_origin_changed");
            }
            syncOriginBindingsOnUiThread();
        });
    }

    public void setUrl(final String url) {
        if (url == null || url.isEmpty()) return;
        mainHandler.post(() -> {
            synchronized (lock) {
                if (destroyed) return;
                if (url.equals(lastRequestedUrl)) return;
            }
            Uri parsed = Uri.parse(url);
            String urlOrigin = canonicalHttpsOrigin(parsed);
            if (urlOrigin == null) {
                emitError("ERR_INVALID_URL", "TrustedWebView only accepts strict HTTPS URLs");
                return;
            }
            boolean needBind = false;
            synchronized (lock) {
                if (destroyed) return;
                if (allowedOrigin.isEmpty()) {
                    allowedOrigin = urlOrigin;
                    needBind = true;
                }
                lastRequestedUrl = url;
                retireLeasesLocked("set_url");
            }
            if (needBind) {
                syncOriginBindingsOnUiThread();
            }
            webView.loadUrl(url);
        });
    }

    public void setInjectedJavaScript(final String script) {
        final String next = script != null ? script : "";
        mainHandler.post(() -> {
            synchronized (lock) {
                if (destroyed) return;
                if (next.equals(injectedScript)) return;
                injectedScript = next;
            }
            syncOriginBindingsOnUiThread();
            String current = webView.getUrl();
            if (current != null && !current.isEmpty()) {
                injectCurrentScriptIfHttps(webView, current);
            }
        });
    }

    private void syncOriginBindingsOnUiThread() {
        final String origin;
        final String script;
        synchronized (lock) {
            if (destroyed) return;
            origin = allowedOrigin;
            script = injectedScript;
        }
        if (documentStartHandler != null) {
            try {
                documentStartHandler.remove();
            } catch (Throwable ignored) {}
            documentStartHandler = null;
        }
        if (listenerRegistered) {
            try {
                WebViewCompat.removeWebMessageListener(webView, JS_OBJECT_NAME);
            } catch (Throwable ignored) {}
            listenerRegistered = false;
        }
        if (origin.isEmpty()) {
            return;
        }
        Set<String> exactRule = Collections.singleton(origin);
        if (trustedChannelAvailable) {
            try {
                WebViewCompat.addWebMessageListener(
                        this.webView,
                        JS_OBJECT_NAME,
                        exactRule,
                        new WebViewCompat.WebMessageListener() {
                            @Override
                            public void onPostMessage(
                                    WebView view,
                                    WebMessageCompat message,
                                    Uri sourceOrigin,
                                    boolean isMainFrame,
                                    JavaScriptReplyProxy replyProxy) {
                                handleTrustedPostMessage(message, sourceOrigin, isMainFrame, replyProxy);
                            }
                        });
                listenerRegistered = true;
                Log.i(TAG, "registered WebMessageListener viewId=" + viewId + " exactOrigin=" + origin);
            } catch (Throwable t) {
                Log.e(TAG, "addWebMessageListener failed for " + origin + ": " + t.getMessage());
            }
        }
        if (documentStartSupported && !script.isEmpty()) {
            try {
                documentStartHandler = WebViewCompat.addDocumentStartJavaScript(
                        webView, script, exactRule);
                Log.i(TAG, "registered DocumentStartJavaScript viewId=" + viewId + " exactOrigin=" + origin);
            } catch (Throwable t) {
                Log.w(TAG, "addDocumentStartJavaScript failed for " + origin + ": " + t.getMessage());
            }
        }
    }

    public void navigate(final String action, final String url) {
        if (action == null) return;
        mainHandler.post(() -> {
            synchronized (lock) {
                if (destroyed) return;
            }
            switch (action) {
                case "back":
                    if (webView.canGoBack()) {
                        retireLeasesInternal("go_back");
                        webView.goBack();
                    }
                    break;
                case "forward":
                    if (webView.canGoForward()) {
                        retireLeasesInternal("go_forward");
                        webView.goForward();
                    }
                    break;
                case "reload":
                    retireLeasesInternal("reload");
                    webView.reload();
                    break;
                case "stop":
                    retireLeasesInternal("stop");
                    webView.stopLoading();
                    break;
                case "load":
                    if (url != null && canonicalHttpsOrigin(Uri.parse(url)) != null) {
                        synchronized (lock) {
                            lastRequestedUrl = url;
                            retireLeasesLocked("explicit_load");
                        }
                        webView.loadUrl(url);
                    } else {
                        emitError("ERR_INVALID_URL", "TrustedWebView only accepts strict HTTPS URLs");
                    }
                    break;
                default:
                    break;
            }
        });
    }

    public void retireLeases() {
        retireLeasesInternal("host_retire");
    }

    public boolean isLeaseCurrent(String leaseId, long expectedGeneration, String expectedOrigin) {
        if (leaseId == null || expectedOrigin == null) return false;
        synchronized (lock) {
            if (destroyed || documentGeneration != expectedGeneration) return false;
            Lease lease = leases.get(leaseId);
            return lease != null
                    && lease.generation == expectedGeneration
                    && lease.origin.equals(expectedOrigin);
        }
    }

    public boolean reply(String leaseId, long expectedGeneration, String expectedOrigin, final String payload) {
        if (leaseId == null || expectedOrigin == null || payload == null) return false;
        final Lease lease;
        synchronized (lock) {
            if (destroyed || documentGeneration != expectedGeneration) return false;
            Lease found = leases.remove(leaseId);
            if (found == null
                    || found.generation != expectedGeneration
                    || !found.origin.equals(expectedOrigin)) {
                return false;
            }
            lease = found;
        }
        mainHandler.post(() -> {
            try {
                lease.replyProxy.postMessage(payload);
                Log.i(TAG, "trustedReply delivered viewId=" + viewId + " leaseId=" + lease.leaseId + " origin=" + lease.origin);
            } catch (Throwable t) {
                Log.w(TAG, "JavaScriptReplyProxy.postMessage failed: " + t.getMessage());
            }
        });
        return true;
    }

    public void destroy() {
        retireLeasesInternal("destroy");
        mainHandler.post(() -> {
            synchronized (lock) {
                destroyed = true;
                leases.clear();
            }
            if (documentStartHandler != null) {
                try {
                    documentStartHandler.remove();
                } catch (Throwable ignored) {}
                documentStartHandler = null;
            }
            try {
                if (listenerRegistered) {
                    WebViewCompat.removeWebMessageListener(webView, JS_OBJECT_NAME);
                    listenerRegistered = false;
                }
            } catch (Throwable ignored) {}
            try {
                webView.stopLoading();
                webView.loadUrl("about:blank");
                container.removeAllViews();
                webView.destroy();
            } catch (Throwable ignored) {}
        });
    }

    private void handleTrustedPostMessage(
            WebMessageCompat message,
            Uri sourceOrigin,
            boolean isMainFrame,
            JavaScriptReplyProxy replyProxy) {
        if (!trustedChannelAvailable || !isMainFrame || replyProxy == null || message == null) {
            Log.w(TAG, "trustedMessage rejected viewId=" + viewId + " mainFrame=" + isMainFrame + " avail=" + trustedChannelAvailable);
            return;
        }
        String canonicalOrigin = canonicalHttpsOrigin(sourceOrigin);
        if (canonicalOrigin == null) {
            Log.w(TAG, "trustedMessage rejected non-HTTPS origin viewId=" + viewId + " raw=" + sourceOrigin);
            return;
        }
        String data = message.getData();
        if (data == null || data.length() > MAX_MESSAGE_BYTES) {
            Log.w(TAG, "trustedMessage rejected size viewId=" + viewId);
            return;
        }
        long nowMs = SystemClock.elapsedRealtime();
        final String leaseId;
        final long gen;
        synchronized (lock) {
            if (destroyed || leases.size() >= MAX_LEASES || !canonicalOrigin.equals(allowedOrigin)) {
                Log.w(TAG, "trustedMessage rejected scope viewId=" + viewId + " origin=" + canonicalOrigin + " allowed=" + allowedOrigin + " leases=" + leases.size());
                return;
            }
            gen = documentGeneration;
            nextLeaseSeq += 1L;
            leaseId = "v" + viewId + ":g" + gen + ":n" + nextLeaseSeq;
            leases.put(leaseId, new Lease(leaseId, gen, canonicalOrigin, replyProxy));
        }
        try {
            JSONObject obj = new JSONObject();
            obj.put("viewId", viewId);
            obj.put("leaseId", leaseId);
            obj.put("documentGeneration", gen);
            obj.put("origin", canonicalOrigin);
            obj.put("isMainFrame", true);
            obj.put("data", data);
            obj.put("monotonicMs", nowMs);
            Log.i(TAG, "trustedMessage accepted viewId=" + viewId + " leaseId=" + leaseId + " origin=" + canonicalOrigin + " gen=" + gen);
            emitter.accept("trustedMessage", obj.toString());
        } catch (JSONException e) {
            synchronized (lock) {
                leases.remove(leaseId);
            }
        }
    }

    private void injectCurrentScriptIfHttps(WebView view, String url) {
        if (url == null || canonicalHttpsOrigin(Uri.parse(url)) == null) return;
        final String script;
        synchronized (lock) {
            script = injectedScript;
        }
        if (script != null && !script.isEmpty()) {
            view.evaluateJavascript(script, null);
        }
    }

    private void retireLeasesInternal(String reason) {
        synchronized (lock) {
            retireLeasesLocked(reason);
        }
    }

    private void retireLeasesLocked(String reason) {
        int cleared = leases.size();
        leases.clear();
        documentGeneration += 1L;
        if (cleared > 0) {
            Log.i(TAG, "retired " + cleared + " trusted leases viewId=" + viewId
                    + " nextGen=" + documentGeneration + " reason=" + reason);
        }
    }

    private void emitReady() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("viewId", viewId);
            obj.put("trustedChannelAvailable", trustedChannelAvailable);
            obj.put("documentStartSupported", documentStartSupported);
            emitter.accept("ready", obj.toString());
        } catch (JSONException ignored) {}
    }

    private void emitLoadEvent(String name, String url) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("viewId", viewId);
            obj.put("url", url != null ? url : "");
            synchronized (lock) {
                obj.put("documentGeneration", documentGeneration);
            }
            emitter.accept(name, obj.toString());
        } catch (JSONException ignored) {}
    }

    private void emitNavigation(WebView view, String url, String title, boolean loading) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("viewId", viewId);
            obj.put("url", url != null ? url : "");
            obj.put("title", title != null ? title : "");
            obj.put("canGoBack", view.canGoBack());
            obj.put("canGoForward", view.canGoForward());
            obj.put("loading", loading);
            synchronized (lock) {
                obj.put("documentGeneration", documentGeneration);
            }
            emitter.accept("navigation", obj.toString());
        } catch (JSONException ignored) {}
    }

    private void emitError(String code, String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("viewId", viewId);
            obj.put("code", code);
            obj.put("message", message != null ? message : "");
            emitter.accept("error", obj.toString());
        } catch (JSONException ignored) {}
    }

    /**
     * Extracts canonical {@code https://host[:port]} strictly from a Chromium-verified Uri.
     * Returns null for non-HTTPS, null/empty host, userinfo, or invalid port.
     */
    public static String canonicalHttpsOrigin(Uri uri) {
        if (uri == null) return null;
        String scheme = uri.getScheme();
        if (scheme == null || !"https".equalsIgnoreCase(scheme)) return null;
        String userInfo = uri.getUserInfo();
        if (userInfo != null && !userInfo.isEmpty()) return null;
        String host = uri.getHost();
        if (host == null || host.isEmpty()) return null;
        int port = uri.getPort();
        if (port == -1 || port == 443) {
            return "https://" + host.toLowerCase(Locale.US);
        }
        if (port <= 0 || port > 65535) return null;
        return "https://" + host.toLowerCase(Locale.US) + ":" + port;
    }
}
