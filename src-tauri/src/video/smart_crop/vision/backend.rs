#[cfg(windows)]
use std::collections::HashSet;
use std::path::Path;
#[cfg(windows)]
use std::sync::{Mutex, OnceLock};

#[cfg(target_os = "macos")]
use std::path::PathBuf;

#[cfg(target_os = "macos")]
use super::coreml_model::{self, CoreMlVisionModel};
#[cfg(windows)]
use super::model::WinMlModel;
use super::ort_model::OrtVisionModel;
use super::types::{NativeVisionDevice, NativeVisionError, VisionModel};

/// Model kinds the OS WinML already failed to load in this process; later
/// creations go straight to ORT instead of re-running WinML calibration.
#[cfg(windows)]
static WINML_UNSUPPORTED: OnceLock<Mutex<HashSet<VisionModel>>> = OnceLock::new();

#[cfg(windows)]
fn winml_unsupported() -> &'static Mutex<HashSet<VisionModel>> {
    WINML_UNSUPPORTED.get_or_init(|| Mutex::new(HashSet::new()))
}

/// `OPEN_CLIPPER_VISION_BACKEND=ort` skips WinML, to exercise the Windows 10
/// path on Windows 11.
#[cfg(windows)]
fn force_ort() -> bool {
    std::env::var("OPEN_CLIPPER_VISION_BACKEND")
        .is_ok_and(|value| value.eq_ignore_ascii_case("ort"))
}

/// OS WinML first (unchanged Windows 11 path), bundled ORT when WinML cannot
/// create a session for the model.
pub enum NativeVisionModel {
    #[cfg(windows)]
    WinMl(WinMlModel),
    Ort(OrtVisionModel),
    #[cfg(target_os = "macos")]
    CoreMl(CoreMlSession),
}

impl NativeVisionModel {
    #[allow(clippy::too_many_arguments)]
    pub fn create_into(
        kind: VisionModel,
        path: &Path,
        fp16_path: Option<&Path>,
        input_name: &str,
        output_names: &[&str],
        first_shape: &[i64],
        first_input: &[f32],
        first_outputs: &mut Vec<Vec<f32>>,
    ) -> Result<Self, NativeVisionError> {
        #[cfg(windows)]
        let skip_winml = force_ort()
            || winml_unsupported()
                .lock()
                .is_ok_and(|unsupported| unsupported.contains(&kind));
        #[cfg(windows)]
        let winml_error = if skip_winml {
            None
        } else {
            match WinMlModel::create_into(
                kind,
                path,
                fp16_path,
                input_name,
                output_names,
                first_shape,
                first_input,
                first_outputs,
            ) {
                Ok(model) => return Ok(Self::WinMl(model)),
                Err(error) => {
                    log::warn!("WinML cannot run {kind:?}, falling back to ORT: {error}");
                    if let Ok(mut unsupported) = winml_unsupported().lock() {
                        unsupported.insert(kind);
                    }
                    Some(error)
                }
            }
        };

        #[cfg(target_os = "macos")]
        let _ = fp16_path;
        #[cfg(target_os = "macos")]
        if let Some(model) = Self::native_coreml(path, input_name, output_names, |model| {
            model.evaluate_into(first_shape, first_input, first_outputs)
        }) {
            return Ok(model);
        }
        #[cfg(windows)]
        let created =
            OrtVisionModel::create(path, input_name, output_names).and_then(|mut model| {
                model.evaluate_into(first_shape, first_input, first_outputs)?;
                Ok(model)
            });
        #[cfg(target_os = "macos")]
        let created = OrtVisionModel::create_probed(path, input_name, output_names, |model| {
            model.evaluate_into(first_shape, first_input, first_outputs)
        });
        match created {
            Ok(model) => {
                log::info!("Vision {kind:?} running on ORT device={:?}", model.device());
                Ok(Self::Ort(model))
            }
            Err(error) => {
                log::error!("ORT fallback failed for {kind:?}: {error}");
                // Surface the original WinML failure; ORT is only a fallback.
                #[cfg(windows)]
                let error = winml_error.unwrap_or(error);
                Err(error)
            }
        }
    }

    /// ORT DirectML session that skips WinML (the face detector graphs).
    pub fn create_ort(
        path: &Path,
        input_name: &str,
        output_names: &[&str],
    ) -> Result<Self, NativeVisionError> {
        #[cfg(target_os = "macos")]
        if let Some(model) = Self::native_coreml(path, input_name, output_names, |_| Ok(())) {
            return Ok(model);
        }
        OrtVisionModel::create(path, input_name, output_names).map(Self::Ort)
    }

    /// The native Core ML copy of `path`, when one is bundled and passes `probe`.
    #[cfg(target_os = "macos")]
    fn native_coreml(
        path: &Path,
        input_name: &str,
        output_names: &[&str],
        probe: impl FnOnce(&mut CoreMlVisionModel) -> Result<(), NativeVisionError>,
    ) -> Option<Self> {
        let package = coreml_model::package_for(path)?;
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("?");
        match CoreMlVisionModel::open(&package, input_name, output_names).and_then(|mut model| {
            probe(&mut model)?;
            Ok(model)
        }) {
            Ok(model) => {
                log::info!("Vision {name} running on native Core ML");
                Some(Self::CoreMl(CoreMlSession {
                    model,
                    onnx_path: path.to_path_buf(),
                    input_name: input_name.to_owned(),
                    output_names: output_names.iter().map(|name| (*name).to_owned()).collect(),
                }))
            }
            Err(error) => {
                log::warn!("Native Core ML unavailable for {name}, using ORT: {error}");
                None
            }
        }
    }

    /// Evaluates a uint8-input graph created by `create_ort`.
    pub fn evaluate_u8_into(
        &mut self,
        shape: &[i64],
        input: &[u8],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), NativeVisionError> {
        match self {
            Self::Ort(model) => model.evaluate_u8_into(shape, input, output),
            #[cfg(target_os = "macos")]
            Self::CoreMl(session) => match session.model.evaluate_u8_into(shape, input, output) {
                Ok(()) => Ok(()),
                Err(error) => {
                    let model = session
                        .fall_back(error, |model| model.evaluate_u8_into(shape, input, output))?;
                    *self = Self::Ort(model);
                    Ok(())
                }
            },
            #[cfg(windows)]
            Self::WinMl(_) => Err(NativeVisionError::new(
                "tensor_contract_mismatch",
                "uint8 input requires the ORT backend",
                true,
            )),
        }
    }

    pub fn evaluate_into(
        &mut self,
        shape: &[i64],
        input: &[f32],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), NativeVisionError> {
        match self {
            #[cfg(windows)]
            Self::WinMl(model) => model.evaluate_into(shape, input, output),
            Self::Ort(model) => model.evaluate_into(shape, input, output),
            #[cfg(target_os = "macos")]
            Self::CoreMl(session) => match session.model.evaluate_into(shape, input, output) {
                Ok(()) => Ok(()),
                Err(error) => {
                    let model = session
                        .fall_back(error, |model| model.evaluate_into(shape, input, output))?;
                    *self = Self::Ort(model);
                    Ok(())
                }
            },
        }
    }

    pub fn device(&self) -> NativeVisionDevice {
        match self {
            #[cfg(windows)]
            Self::WinMl(model) => model.device(),
            Self::Ort(model) => model.device(),
            #[cfg(target_os = "macos")]
            Self::CoreMl(_) => NativeVisionDevice::CoreMl,
        }
    }
}

/// A native Core ML session plus what it takes to rebuild the ORT session if
/// Core ML fails at run time, so one bad prediction never aborts an analysis.
#[cfg(target_os = "macos")]
pub struct CoreMlSession {
    model: CoreMlVisionModel,
    onnx_path: PathBuf,
    input_name: String,
    output_names: Vec<String>,
}

#[cfg(target_os = "macos")]
impl CoreMlSession {
    /// Builds the ORT session (Core ML provider, then CPU) and runs the failed
    /// evaluation on it.
    fn fall_back(
        &self,
        error: NativeVisionError,
        evaluate: impl FnMut(&mut OrtVisionModel) -> Result<(), NativeVisionError>,
    ) -> Result<OrtVisionModel, NativeVisionError> {
        log::warn!(
            "Native Core ML failed for {}, switching to ORT: {error}",
            self.onnx_path.display()
        );
        let outputs: Vec<&str> = self.output_names.iter().map(String::as_str).collect();
        OrtVisionModel::create_probed(&self.onnx_path, &self.input_name, &outputs, evaluate)
    }
}
