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

## Android implementation status (`ext/nsh-trusted-webview`)

- Standalone native view extension: `ext/nsh-trusted-webview` (`<TrustedWebView>` + `TrustedWebViewNative`, registered in `nsh.json` and `nsh.lock`).
- Pinned AndroidX WebKit artifact: `ext/nsh-trusted-webview/android/webkit-1.14.0.aar` (SHA-256 `265604786ea1c9679e3f860f7f13072375c141f46db9092ed8ef5ecd599a516d`), packaged into APK `classes2.dex` alongside `nsh-trusted-webview.aar` (verified via `dexdump`).
- Runtime channel: checks `WebViewFeature.WEB_MESSAGE_LISTENER`, registers `WebViewCompat.addWebMessageListener` and `WebViewCompat.addDocumentStartJavaScript` scoped to exact canonical HTTPS `allowedOrigin` (`Collections.singleton(origin)`), validates native `isMainFrame == true` and `sourceOrigin` in Java, stores bounded (`MAX_LEASES = 128`) one-shot `JavaScriptReplyProxy` leases bound to `(viewId, documentGeneration, origin)`, retires all leases on main-document navigation/reload/renderer-loss/teardown, and uses `SystemClock.elapsedRealtime()` for monotonic timestamps. Never falls back to `addJavascriptInterface` or `evaluateJavascript` for replies.
- Verified APK: `.nsh/out/Fresnica.apk` (`arm64-v8a` + `x86_64`, SHA-256 `b9b71b2406af87d803ea39ff135150c43f77d9d28e8955f180463dca7ae4137c`, `apksigner` v2+v3 verified, `zipalign -c -P 16` passed).
- Android 35 live verification (`emulator-5554`, `https://mainnet.blend.capital` via `Varial` / Freighter protocol):
  - `WEB_MESSAGE_LISTENER=true`, `DOCUMENT_START_SCRIPT=true`, exact origin bound (`https://mainnet.blend.capital`).
  - `trustedMessage accepted` (`leaseId=v1:g7:n1`) -> Fresnica native explicit consent sheet (`Allow once` / `Allow always`) -> `trustedReply delivered` (`v1:g7:n1`, `v1:g7:n2`) -> Blend connected and displayed `GDTH...ZEQL`, browser menu showed `Connected` / `Disconnect`.
  - Reload incremented document generation (`gen=7` -> `gen=10`), retired prior leases, and issued fresh lease `v1:g10:n3` cleanly with `0` crashes and `0` NSH errors.
- dApp local OS notifications (`SHOW_SYSTEM_NOTIFICATION`) & D08 asset/contract review (`ADD_ASSET` / `TRACK_CONTRACT`):
  - `TrustedWebViewBox.showNotification` mirrors `ref-mobile` `DappNotificationModule.kt` (`SystemClock.elapsedRealtime()` 5s monotonic window, 10s rate limit, foreground window focus gate, `NotificationChannel("dapp_local")`, `VISIBILITY_SECRET`, exact re-check immediately before `NotificationManager.notify`), paired with read-only `FresnicaNotificationClock.now()` metadata.
  - `src/core/dappAssetAdapter.ts` and `DappScreen.tsx` wire D08 `track-contract` (explicit contract review -> `trackContractToken`) and `add-asset` (explicit trustline preparation + passphrase/biometric review -> journaled trustline submission -> one-shot reply delivery) exclusively through the verified trusted native transport.
- Still `Pending` (not closed by Android emulator proof alone):
  - iOS native `WKScriptMessageHandlerWithReply` extension + iOS device acceptance.
  - Android device/WebView provider matrix without `WEB_MESSAGE_LISTENER` (fail-closed read-only navigation verification on older WebView).
  - Physical 16 KB page-size Android device & hardware biometric prompt verification.
