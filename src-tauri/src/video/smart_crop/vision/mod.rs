//! Synchronous model sessions for the native Clipper worker threads.

mod backend;
#[cfg(windows)]
mod com;
#[cfg(target_os = "macos")]
mod coreml_model;
#[cfg(windows)]
mod device_cache;
#[cfg(windows)]
mod error_util;
#[cfg(windows)]
mod model;
mod ort_model;
mod paths;
#[cfg(windows)]
mod session;
mod types;
pub use backend::NativeVisionModel;

/// Multi-input graphs share the same bundled runtime and provider selection as vision.
pub(crate) fn open_ort_session(path: &std::path::Path) -> Result<ort::session::Session, NativeVisionError> {
    crate::infra::ort_runtime::ensure_ort_loaded()
        .map_err(|error| NativeVisionError::new("model_missing", error, false))?;
    let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("?");
    // Core ML splits Light-ASD's GRU graph into 14 partitions; measured on Apple
    // Silicon the CPU runs it ~35% faster with the same scores (within 5e-7).
    #[cfg(target_os = "macos")]
    if name.starts_with("light_asd") {
        return ort_model::OrtVisionModel::build(path, false);
    }
    ort_model::OrtVisionModel::build(path, true)
        .inspect(|_| {
            #[cfg(target_os = "macos")]
            log::info!("ORT session {name}: accelerated (Core ML)");
        })
        .or_else(|error| {
            #[cfg(target_os = "macos")]
            log::warn!("ORT session {name}: Core ML unavailable, using CPU: {error}");
            let _ = (&error, name);
            ort_model::OrtVisionModel::build(path, false)
        })
}
pub use paths::{fp16_variant_path, model_file, resource_paths};
pub use types::*;
