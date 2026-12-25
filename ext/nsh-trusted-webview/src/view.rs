//! `<TrustedWebView>` native NSH component.

use nsh_core::{
    JsonValue,
    element::{NativeEvent, native},
    platform::Os,
    prelude::*,
};

pub(crate) const VIEW_COMPONENT: &str = "nsh-trusted-webview/view";

/// Props for `<TrustedWebView>`.
#[derive(Debug, Clone, PartialEq, Props)]
pub struct TrustedWebViewProps {
    /// Strict HTTPS URL to load.
    #[prop(default)]
    pub url: Prop<SharedString>,
    /// Exact canonical HTTPS origin permitted for trusted WebMessageListener & DocumentStartScript.
    #[prop(default)]
    pub allowed_origin: Prop<SharedString>,
    /// Script injected at `document_start` (or `onPageStarted` fallback) for HTTPS main frames.
    #[prop(default)]
    pub injected_java_script: Prop<SharedString>,
    /// Accessibility label for the WebView container.
    pub accessibility_label: Prop<Option<SharedString>>,
}

/// Events emitted by `<TrustedWebView>`.
#[derive(Debug, Clone, PartialEq, Event)]
#[non_exhaustive]
pub enum TrustedWebViewEvent {
    /// View initialized and reported whether the native trusted channel is available.
    #[non_exhaustive]
    Ready {
        /// Native view handle used with `TrustedWebViewNative`.
        view_id: i64,
        /// True when `WEB_MESSAGE_LISTENER` is active.
        trusted_channel_available: bool,
        /// True when `DOCUMENT_START_SCRIPT` is active.
        document_start_supported: bool,
    },
    /// A verified main-frame HTTPS message with an opaque one-shot lease.
    #[non_exhaustive]
    TrustedMessage {
        /// Native view handle.
        view_id: i64,
        /// Opaque one-shot lease identifier.
        lease_id: String,
        /// Committed document generation bound to this lease.
        document_generation: i64,
        /// Canonical HTTPS sender origin verified natively.
        origin: String,
        /// Always true for emitted trusted messages.
        is_main_frame: bool,
        /// Raw message string payload.
        data: String,
        /// Native monotonic timestamp in milliseconds (`SystemClock.elapsedRealtime()`).
        monotonic_ms: i64,
    },
    /// Navigation state update.
    #[non_exhaustive]
    Navigation {
        /// Native view handle.
        view_id: i64,
        /// Current URL.
        url: String,
        /// Current page title.
        title: String,
        /// Whether history back is available.
        can_go_back: bool,
        /// Whether history forward is available.
        can_go_forward: bool,
        /// Whether a navigation is loading.
        loading: bool,
        /// Current document generation.
        document_generation: i64,
    },
    /// Main-frame page load started.
    #[non_exhaustive]
    LoadStart {
        /// Native view handle.
        view_id: i64,
        /// URL being loaded.
        url: String,
        /// Document generation after lease retirement.
        document_generation: i64,
    },
    /// Main-frame page load finished.
    #[non_exhaustive]
    LoadEnd {
        /// Native view handle.
        view_id: i64,
        /// Loaded URL.
        url: String,
        /// Document generation.
        document_generation: i64,
    },
    /// Error emitted by the native WebView.
    #[non_exhaustive]
    Error {
        /// Native view handle.
        view_id: i64,
        /// Machine error code.
        code: String,
        /// Human error message.
        message: String,
    },
}

fn s(v: &JsonValue, key: &str) -> String {
    v.get(key).and_then(JsonValue::as_str).unwrap_or("").to_owned()
}

fn i(v: &JsonValue, key: &str) -> i64 {
    v.get(key).and_then(JsonValue::as_i64).unwrap_or(0)
}

fn b(v: &JsonValue, key: &str) -> bool {
    v.get(key).and_then(JsonValue::as_bool).unwrap_or(false)
}

/// Embedded trusted HTTPS WebView using AndroidX WebKit `WebMessageListener` on Android.
#[component]
pub fn TrustedWebView(
    props: TrustedWebViewProps,
    cx: Scope<TrustedWebViewEvent>,
) -> impl IntoElement {
    let TrustedWebViewProps {
        url,
        allowed_origin,
        injected_java_script,
        accessibility_label,
    } = props;

    if os() != Os::Android {
        return view()
            .flex_1()
            .optional_label(move || accessibility_label.get())
            .into_element();
    }

    native(VIEW_COMPONENT)
        .flex_1()
        .prop("allowedOrigin", move || JsonValue::String(allowed_origin.get().to_string()))
        .prop("url", move || JsonValue::String(url.get().to_string()))
        .prop("injectedJavaScript", move || {
            JsonValue::String(injected_java_script.get().to_string())
        })
        .accessible(true)
        .optional_label(move || accessibility_label.get())
        .on_native_event(move |event: &NativeEvent| match &*event.name {
            "ready" => cx.emit(TrustedWebViewEvent::Ready {
                view_id: i(&event.data, "viewId"),
                trusted_channel_available: b(&event.data, "trustedChannelAvailable"),
                document_start_supported: b(&event.data, "documentStartSupported"),
            }),
            "trustedMessage" => cx.emit(TrustedWebViewEvent::TrustedMessage {
                view_id: i(&event.data, "viewId"),
                lease_id: s(&event.data, "leaseId"),
                document_generation: i(&event.data, "documentGeneration"),
                origin: s(&event.data, "origin"),
                is_main_frame: b(&event.data, "isMainFrame"),
                data: s(&event.data, "data"),
                monotonic_ms: i(&event.data, "monotonicMs"),
            }),
            "navigation" => cx.emit(TrustedWebViewEvent::Navigation {
                view_id: i(&event.data, "viewId"),
                url: s(&event.data, "url"),
                title: s(&event.data, "title"),
                can_go_back: b(&event.data, "canGoBack"),
                can_go_forward: b(&event.data, "canGoForward"),
                loading: b(&event.data, "loading"),
                document_generation: i(&event.data, "documentGeneration"),
            }),
            "loadStart" => cx.emit(TrustedWebViewEvent::LoadStart {
                view_id: i(&event.data, "viewId"),
                url: s(&event.data, "url"),
                document_generation: i(&event.data, "documentGeneration"),
            }),
            "loadEnd" => cx.emit(TrustedWebViewEvent::LoadEnd {
                view_id: i(&event.data, "viewId"),
                url: s(&event.data, "url"),
                document_generation: i(&event.data, "documentGeneration"),
            }),
            "error" => cx.emit(TrustedWebViewEvent::Error {
                view_id: i(&event.data, "viewId"),
                code: s(&event.data, "code"),
                message: s(&event.data, "message"),
            }),
            _ => {}
        })
        .into_element()
}
