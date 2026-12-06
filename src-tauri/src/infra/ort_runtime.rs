//! Process-wide platform ONNX Runtime loader for the `ort` crate.
//! `ort::init_from(..).commit()` may run only once, so vocals isolation and
//! the vision fallback share this guard.

#[cfg(windows)]
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

static ORT_INIT: Mutex<bool> = Mutex::new(false);

pub fn ensure_ort_loaded() -> Result<(), String> {
    let mut initialized = ORT_INIT
        .lock()
        .map_err(|_| "ORT init lock poisoned".to_string())?;
    if *initialized {
        return Ok(());
    }

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|parent| parent.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));

    let mut candidates = Vec::new();
    if let Ok(path) = std::env::var("OPEN_CLIPPER_ORT_DLL") {
        candidates.push(PathBuf::from(path));
    }
    #[cfg(windows)]
    {
        // Windows sherpa uses an older runtime. Load the separate DirectML build.
        candidates.push(exe_dir.join("onnxruntime_ort.dll"));
        candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join(
            "../third_party/onnxruntime-directml/1.23.0/runtimes/win-x64/native/onnxruntime.dll",
        ));
    }
    #[cfg(target_os = "macos")]
    {
        const RUNTIME: &str = "libonnxruntime.1.27.0.dylib";
        candidates.push(exe_dir.join("../Frameworks").join(RUNTIME));
        candidates.push(exe_dir.join(RUNTIME));
        candidates.push(exe_dir.join("..").join(RUNTIME));
        #[cfg(test)]
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../third_party/macos-arm64/runtime")
                .join(RUNTIME),
        );
    }

    let dll = candidates
        .iter()
        .find(|path| path.is_file())
        .ok_or_else(|| format!("ONNX Runtime library missing. Checked {candidates:?}"))?;
    log::info!("ORT loaded from {}", dll.display());
    ort::init_from(dll.to_string_lossy().as_ref())
        .map_err(|error| format!("Failed to load ONNX Runtime: {error}"))?
        .commit();
    *initialized = true;
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_coreml(model: &std::path::Path) -> Option<ort::ep::ExecutionProviderDispatch> {
    use ort::ep::coreml::{ComputeUnits, ModelFormat};

    let (units, mode) = match std::env::var("OPEN_CLIPPER_COREML").as_deref() {
        Ok("cpu") => return None,
        Ok("gpu") => (ComputeUnits::CPUAndGPU, "gpu"),
        _ => (ComputeUnits::All, "all"),
    };
    let mut provider = ort::ep::CoreML::default()
        .with_model_format(ModelFormat::MLProgram)
        .with_compute_units(units)
        .with_profile_compute_plan(
            std::env::var("OPEN_CLIPPER_COREML_PROFILE").as_deref() == Ok("1"),
        );

    if let Some(cache) = coreml_cache_dir(model, mode) {
        if std::fs::create_dir_all(&cache).is_ok() {
            provider = provider.with_model_cache_dir(cache.display());
        }
    }
    Some(provider.build().error_on_failure())
}

#[cfg(target_os = "macos")]
fn coreml_cache_dir(model: &std::path::Path, mode: &str) -> Option<PathBuf> {
    let metadata = model.metadata().ok()?;
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some(
        dirs::cache_dir()?
            .join(crate::infra::APP_IDENTIFIER)
            .join("coreml")
            .join(env!("CARGO_PKG_VERSION"))
            .join(mode)
            .join(model.file_name()?)
            .join(format!("{}-{}", metadata.len(), modified.as_nanos())),
    )
}
