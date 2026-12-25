use serde_json::json;

pub fn capabilities_json() -> String {
    json!({
        "platform": "apple",
        "screenCaptureSupported": false,
        "sensitiveClipboardSupported": cfg!(target_os="ios"),
    })
    .to_string()
}

pub fn set_screen_capture_protected(_enabled: bool) -> Result<bool, String> {
    Ok(false)
}

#[cfg(target_os="ios")]
unsafe extern "C" {
    fn fresnica_private_clipboard(bytes: *const u8, length: usize) -> bool;
}

#[cfg(target_os="ios")]
pub fn copy_sensitive_text(text: &str) -> Result<bool, String> {
    // Synchronous call, the borrowed bytes live until UIKit returns.
    Ok(unsafe { fresnica_private_clipboard(text.as_ptr(), text.len()) })
}

#[cfg(target_os="ios")]
pub fn clear_sensitive_clipboard() -> Result<bool, String> {
    Ok(unsafe { fresnica_private_clipboard(std::ptr::null(), 0) })
}

#[cfg(not(target_os="ios"))]
pub fn copy_sensitive_text(_text: &str) -> Result<bool, String> {
    Ok(false)
}
