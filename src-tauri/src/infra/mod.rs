#[cfg(target_os = "macos")]
pub mod coreml;
pub mod error;
pub mod media_protocol;
pub mod model_cache;
pub mod model_download;
pub mod ort_runtime;
pub mod sandbox_bookmarks;

/// Must match `identifier` in tauri.conf.json / tauri.macos.conf.json.
#[cfg(target_os = "macos")]
pub const APP_IDENTIFIER: &str = "com.grepcut.openclipper";
#[cfg(not(target_os = "macos"))]
pub const APP_IDENTIFIER: &str = "com.openclipper.app";
