mod platform;

use nsh_core::prelude::*;

/// Standalone cross-platform privacy shield native module:
/// Android `FLAG_SECURE` and Android 13+ `EXTRA_IS_SENSITIVE` clipboard via JNI,
/// with honest capability reporting on other platforms.
#[native_module("nsh-privacy-shield/native")]
fn native(registry: &mut Registry) {
    registry.module::<PrivacyShield>();
}

/// Static native privacy shield API imported via `nsh-privacy-shield`.
#[module]
pub struct PrivacyShield;

#[module]
impl PrivacyShield {
    /// Returns JSON `{ platform, screenCaptureSupported, sensitiveClipboardSupported }`.
    pub fn capabilities() -> String {
        platform::capabilities_json()
    }

    /// Enables or disables OS-level screenshot/screen-recording protection when supported.
    pub fn set_screen_capture_protected(enabled: bool) -> Result<bool, String> {
        platform::set_screen_capture_protected(enabled)
    }

    /// Confirms protection on this element's own Android dialog, not the Activity behind it.
    pub async fn protect_dialog_of(anchor: nsh_core::element::NodeRef) -> bool {
        #[cfg(target_os = "android")]
        {
            run_on_main_thread(move || platform::protect_dialog_of(anchor.0))
                .await
                .unwrap_or(false)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = anchor;
            false
        }
    }

    /// Clears only a clipboard item still owned by this disclosure.
    pub fn clear_sensitive_clipboard() -> Result<bool, String> {
        #[cfg(any(target_os="android", target_os="ios"))]
        { platform::clear_sensitive_clipboard() }
        #[cfg(not(any(target_os="android", target_os="ios")))]
        { Ok(false) }
    }

    /// Copies sensitive text to the system clipboard with OS sensitivity flags when supported.
    pub fn copy_sensitive_text(text: String) -> Result<bool, String> {
        platform::copy_sensitive_text(&text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capabilities_returns_valid_json() {
        let v: serde_json::Value = serde_json::from_str(&PrivacyShield::capabilities()).unwrap();
        assert!(v.get("platform").is_some());
        assert!(v.get("screenCaptureSupported").is_some());
        assert!(v.get("sensitiveClipboardSupported").is_some());
    }
}
