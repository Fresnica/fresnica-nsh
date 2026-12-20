#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
pub use android::*;

#[cfg(target_vendor = "apple")]
mod apple;
#[cfg(target_vendor = "apple")]
pub use apple::*;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::*;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::*;

#[cfg(not(any(
    target_os = "android",
    target_vendor = "apple",
    target_os = "windows",
    target_os = "linux"
)))]
mod unsupported;
#[cfg(not(any(
    target_os = "android",
    target_vendor = "apple",
    target_os = "windows",
    target_os = "linux"
)))]
pub use unsupported::*;
