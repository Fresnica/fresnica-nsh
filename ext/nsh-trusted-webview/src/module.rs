//! Native module `TrustedWebViewNative` exposing provider availability, monotonic clock,
//! lease checks, one-shot replies, retirement, and navigation commands.

use nsh_core::prelude::*;

use crate::fake;

#[cfg(target_os = "android")]
use crate::android as platform;

#[cfg(not(target_os = "android"))]
mod platform {
    pub(crate) fn available() -> bool {
        false
    }
    pub(crate) fn monotonic_now_ms() -> i64 {
        0
    }
    pub(crate) fn is_lease_current(_: i64, _: &str, _: i64, _: &str) -> bool {
        false
    }
    pub(crate) fn reply(_: i64, _: &str, _: i64, _: &str, _: &str) -> bool {
        false
    }
    pub(crate) fn retire(_: i64) {}
    pub(crate) fn navigate(_: i64, _: &str, _: &str) {}
    pub(crate) fn deliver_notification(_: &str, _: &str, _: &str, _: i64) -> bool {
        false
    }
}

/// Trusted native WebView transport controls and document lease verification.
#[module]
pub struct TrustedWebViewNative;

#[module]
impl TrustedWebViewNative {
    /// Returns true only when the platform WebView supports native source-origin
    /// and one-shot reply handles (AndroidX WebKit `WEB_MESSAGE_LISTENER`).
    pub fn available() -> bool {
        fake::installed().map_or_else(platform::available, |f| f.available())
    }

    /// Returns the native monotonic clock in milliseconds (`SystemClock.elapsedRealtime()` on Android).
    pub fn monotonic_now_ms() -> i64 {
        fake::installed().map_or_else(platform::monotonic_now_ms, |f| f.monotonic_now_ms())
    }

    /// Returns true only while `lease_id` is still live for the exact `(view_id, generation, origin)`.
    pub fn is_lease_current(
        view_id: i64,
        lease_id: String,
        document_generation: i64,
        origin: String,
    ) -> bool {
        fake::installed().map_or_else(
            || platform::is_lease_current(view_id, &lease_id, document_generation, &origin),
            |f| f.is_lease_current(view_id, &lease_id, document_generation, &origin),
        )
    }

    /// Atomically consumes `lease_id` and delivers `payload` exclusively to its originating
    /// native `JavaScriptReplyProxy`. Returns false on replay, retirement, or mismatch.
    pub fn reply(
        view_id: i64,
        lease_id: String,
        document_generation: i64,
        origin: String,
        payload: String,
    ) -> bool {
        match fake::installed() {
            Some(f) => f.reply(view_id, &lease_id, document_generation, &origin, payload),
            None => platform::reply(view_id, &lease_id, document_generation, &origin, &payload),
        }
    }

    /// Immediately retires all active message leases for `view_id`.
    pub fn retire(view_id: i64) {
        match fake::installed() {
            Some(f) => f.retire(view_id),
            None => platform::retire(view_id),
        }
    }

    /// Sends a navigation command (`"back"`, `"forward"`, `"reload"`, `"stop"`, `"load"`) to `view_id`.
    pub fn navigate(view_id: i64, action: String, url: String) {
        if fake::installed().is_none() {
            platform::navigate(view_id, &action, &url);
        }
    }

    /// Delivers a local OS notification for a verified dApp request within its 5s monotonic
    /// deadline and 10s rate limit. Returns false on expiry, cooldown, background, or denial.
    pub fn deliver_notification(
        origin: String,
        title: String,
        body: String,
        expires_at_ms: i64,
    ) -> bool {
        match fake::installed() {
            Some(f) => f.deliver_notification(&origin, &title, &body, expires_at_ms),
            None => platform::deliver_notification(&origin, &title, &body, expires_at_ms),
        }
    }
}
