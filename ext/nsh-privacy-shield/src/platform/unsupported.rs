use serde_json::json;

pub fn capabilities_json() -> String {
    json!({
        "platform": "unsupported",
        "screenCaptureSupported": false,
        "sensitiveClipboardSupported": false,
    })
    .to_string()
}

pub fn set_screen_capture_protected(_enabled: bool) -> Result<bool, String> {
    Ok(false)
}

pub fn copy_sensitive_text(_text: &str) -> Result<bool, String> {
    Ok(false)
}
