#[cfg(any(windows, target_os = "macos"))]
pub mod decode;
#[cfg(any(windows, target_os = "macos"))]
pub mod diagnostics;
#[cfg(any(windows, target_os = "macos"))]
pub mod internal;
#[cfg(any(windows, target_os = "macos"))]
pub mod pipeline;
#[cfg(any(windows, target_os = "macos"))]
pub mod preprocess;
#[cfg(any(windows, target_os = "macos"))]
pub mod vision;
pub mod vision_logic;
#[cfg(any(windows, target_os = "macos"))]
pub mod workers;
