# Trusted main-document WebView messages — NSH 0.10.1

Baseline: longbridge/nsh b799cb02bf7b01ffec81b2d2df6b42fee56f9b74. This is an integration contract, not an implemented runtime patch.

## Confirmed baseline

- Android WebBox.java installs a one-way, data-only addJavascriptInterface; command 9 sends to the current web document. Official runtime release classes.dex has the WebBox types, not the AndroidX WebKit types. This runtime has a standalone javac/d8 build.
- iOS web.rs reads WKScriptMessage.body, registers a one-way handler, and dispatches app messages in the current document.
- NSH core current onMessage contract exposes the data only. A current page URL is not sender metadata.

## Proposed opt-in API

- Preserve existing onMessage API for compatibility; it is not accepted as authorization. Privileged integrations opt into a distinct trusted event, with canonical HTTPS sender origin, a native main-frame decision, and opaque one-shot native reply handle.
- Native transport only publishes trusted events while a committed main document and an eligible HTTPS match are active. Compare normalized expected origin to the platform-supplied sender origin (scheme, host, port); don't infer fields from data or current URL. Disable the trusted channel on unsupported platforms/providers.
- Android: pin and package AndroidX WebKit in runtime DEX; check WEB_MESSAGE_LISTENER. Use the native sourceOrigin/isMainFrame inputs and store the JavaScriptReplyProxy. Preserve plain browser navigation when unavailable. Never fall back to a legacy bridge for trusted events.
- iOS: register WKScriptMessageHandlerWithReply for a separate handler, extract WKScriptMessage.frameInfo.securityOrigin and main-frame flag, and retain its matching reply handler. WKFrameInfo is transient metadata and must not be used as persistent identity.
- Maintain a bounded per-view lifetime table. Retire all leases on main-document transition, renderer loss, teardown, or policy change. A reply consumes the original live lease exactly once and never evaluates script in whatever document has since become current. Enforce lifetime both when app opens review and when it finishes; native command always revalidates ownership. Reject absent handle, unsupported platform, wrong origin, stale document or late result. The app continues to enforce its current account/network/session and explicit consent gates.
- Keep navigation/read-only rendering independent of support; do not make balances, signing, or account exposure use a weaker fallback.

## Acceptance, synthetic and non-financial

1. A harmless test message from the current committed HTTPS main frame has the exact canonical sender and a single successful reply.
2. Synthetic contract input marked missing metadata, subframe, different origin, or unsupported provider is never offered an authorization action.
3. Once a same-origin reload, cross-origin redirect, renderer replacement, or close retires the initial page, replying to its previous handle fails. A fresh document's distinct handle remains usable.
4. Normal read-only navigation, history, and loading continue without this optional channel.
5. Verify on packaged Android devices with and without the required WebView feature, and on iOS; unit tests alone don't establish callback/document lifetime.

Primary platform references:
- https://developer.android.com/reference/androidx/webkit/WebViewCompat.WebMessageListener
- https://developer.android.com/reference/androidx/webkit/JavaScriptReplyProxy
- https://developer.apple.com/documentation/webkit/wkframeinfo
- https://developer.apple.com/documentation/webkit/wkscriptmessagehandlerwithreply
