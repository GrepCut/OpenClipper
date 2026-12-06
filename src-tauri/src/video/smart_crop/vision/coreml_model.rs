//! Vision models on native Core ML (see `crate::infra::coreml`).

use std::path::{Path, PathBuf};

use objc2_core_ml::MLComputeUnits;

use super::types::NativeVisionError;
use crate::infra::coreml::CoreMlModel;

pub struct CoreMlVisionModel(CoreMlModel);

/// `<root>/clipper-vision-macos/<stem>.mlpackage` next to an ONNX model, unless
/// `OPEN_CLIPPER_COREML=cpu` or `OPEN_CLIPPER_COREML_NATIVE=0` opts out.
pub fn package_for(onnx_path: &Path) -> Option<PathBuf> {
    if !crate::infra::coreml::enabled() {
        return None;
    }
    let stem = onnx_path.file_stem()?.to_str()?;
    let package = onnx_path
        .parent()?
        .parent()?
        .join("clipper-vision-macos")
        .join(format!("{stem}.mlpackage"));
    package.is_dir().then_some(package)
}

fn evaluation_error(message: String) -> NativeVisionError {
    NativeVisionError::new("evaluation_failed", message, true)
}

impl CoreMlVisionModel {
    pub fn open(
        package: &Path,
        input_name: &str,
        output_names: &[&str],
    ) -> Result<Self, NativeVisionError> {
        // Measured on Apple Silicon: the GPU beats the Neural Engine for these
        // graphs, alone and with the face and object workers running together.
        CoreMlModel::open(package, input_name, output_names, MLComputeUnits::CPUAndGPU)
            .map(Self)
            .map_err(|message| NativeVisionError::new("cpu_session_failed", message, true))
    }

    pub fn evaluate_into(
        &mut self,
        shape: &[i64],
        input: &[f32],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), NativeVisionError> {
        self.0.evaluate_into(shape, input, output).map_err(evaluation_error)
    }

    pub fn evaluate_u8_into(
        &mut self,
        shape: &[i64],
        input: &[u8],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), NativeVisionError> {
        self.0.evaluate_u8_into(shape, input, output).map_err(evaluation_error)
    }
}
