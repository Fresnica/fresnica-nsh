//! Standalone NSH native extension providing a document-bound trusted HTTPS WebView
//! backed by AndroidX WebKit `WebMessageListener` + `JavaScriptReplyProxy`.

mod fake;
mod lease;
mod module;
mod view;

#[cfg(target_os = "android")]
mod android;

use nsh_core::prelude::*;

pub use crate::{
    lease::{LeaseEntry, LeaseTable, MAX_LEASES, MAX_MESSAGE_BYTES, canonical_https_origin},
    module::TrustedWebViewNative,
    view::{TrustedWebView, TrustedWebViewElement, TrustedWebViewEvent, TrustedWebViewProps},
};

#[native_module("nsh-trusted-webview")]
fn native(registry: &mut Registry) {
    registry.register::<TrustedWebView>();
    registry
        .module::<TrustedWebViewNative>()
        .fake(fake::NAME, std::sync::Arc::new(fake::FakeTransport::default()));
}

#[native_components(android)]
fn android_components(components: &nsh::Components) {
    android::register(components);
}
