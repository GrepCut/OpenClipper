use std::path::Path;

use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::TensorRef;

use super::types::{NativeVisionDevice, NativeVisionError};
use crate::infra::ort_runtime::ensure_ort_loaded;

/// Vision session on the bundled ONNX Runtime 1.23 + DirectML. The face
/// detector always runs here; other models only when the OS WinML cannot load
/// them: Windows 10 (build 19041) ships WinML that accepts ONNX IR <= 5 /
/// opset <= 9, older than every bundled vision model.
pub struct OrtVisionModel {
    session: Session,
    input_name: String,
    output_names: Vec<String>,
    device: NativeVisionDevice,
}

impl OrtVisionModel {
    pub fn create(
        path: &Path,
        input_name: &str,
        output_names: &[&str],
    ) -> Result<Self, NativeVisionError> {
        Self::create_probed(path, input_name, output_names, |_| Ok(()))
    }

    /// Like `create`, but runs `probe` on the accelerated session first and
    /// falls back to CPU when it fails (Core ML can reject a model at first run).
    pub fn create_probed(
        path: &Path,
        input_name: &str,
        output_names: &[&str],
        mut probe: impl FnMut(&mut Self) -> Result<(), NativeVisionError>,
    ) -> Result<Self, NativeVisionError> {
        ensure_ort_loaded()
            .map_err(|message| NativeVisionError::new("model_missing", message, true))?;
        #[cfg(windows)]
        let accelerator = Some(NativeVisionDevice::DirectXHighPerformance);
        #[cfg(target_os = "macos")]
        let accelerator =
            crate::infra::ort_runtime::macos_coreml(path).map(|_| NativeVisionDevice::CoreMl);

        let load = |device| {
            Ok::<Self, NativeVisionError>(Self {
                session: Self::build(path, device != NativeVisionDevice::Cpu)?,
                input_name: input_name.to_owned(),
                output_names: output_names.iter().map(|name| (*name).to_owned()).collect(),
                device,
            })
        };
        if let Some(device) = accelerator {
            match load(device).and_then(|mut model| {
                probe(&mut model)?;
                Ok(model)
            }) {
                Ok(model) => return Ok(model),
                Err(error) => {
                    log::warn!("Vision ORT {device:?} unavailable, falling back to CPU: {error}")
                }
            }
        }
        let mut model = load(NativeVisionDevice::Cpu)?;
        probe(&mut model)?;
        Ok(model)
    }

    pub(super) fn build(path: &Path, directml: bool) -> Result<Session, NativeVisionError> {
        let session_error = |error: String| {
            NativeVisionError::new("cpu_session_failed", format!("ORT session: {error}"), true)
        };
        let builder = Session::builder()
            .map_err(|error| session_error(error.to_string()))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|error| session_error(error.to_string()))?;
        let mut builder = if directml {
            #[cfg(windows)]
            {
                // DirectML computes on the GPU; a spinning all-core intra-op pool
                // would only steal CPU from frame decoding and the other workers.
                builder
                    .with_intra_threads(1)
                    .map_err(|error| session_error(error.to_string()))?
                    .with_intra_op_spinning(false)
                    .map_err(|error| session_error(error.to_string()))?
                    .with_execution_providers([
                        ort::ep::DirectML::default().build().error_on_failure()
                    ])
                    .map_err(|error| session_error(error.to_string()))?
            }
            #[cfg(target_os = "macos")]
            {
                let provider = crate::infra::ort_runtime::macos_coreml(path)
                    .ok_or_else(|| session_error("Core ML is disabled".to_owned()))?;
                builder
                    .with_execution_providers([provider])
                    .map_err(|error| session_error(error.to_string()))?
            }
        } else {
            builder
        };
        builder
            .commit_from_file(path)
            .map_err(|error| session_error(error.to_string()))
    }

    pub fn evaluate_into(
        &mut self,
        shape: &[i64],
        input: &[f32],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), NativeVisionError> {
        self.evaluate_typed_into(shape, input, output)
    }

    /// Same as `evaluate_into` for graphs whose input is raw uint8 pixels.
    pub fn evaluate_u8_into(
        &mut self,
        shape: &[i64],
        input: &[u8],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), NativeVisionError> {
        self.evaluate_typed_into(shape, input, output)
    }

    fn evaluate_typed_into<
        T: ort::value::PrimitiveTensorElementType + std::fmt::Debug + Clone + 'static,
    >(
        &mut self,
        shape: &[i64],
        input: &[T],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), NativeVisionError> {
        let evaluation_error = |error: ort::Error| {
            NativeVisionError::new(
                "evaluation_failed",
                format!("ORT evaluation failed: {error}"),
                true,
            )
        };
        let tensor = TensorRef::from_array_view((shape, input)).map_err(|error| {
            NativeVisionError::new(
                "tensor_contract_mismatch",
                format!("ORT input tensor: {error}"),
                true,
            )
        })?;
        let outputs = self
            .session
            .run(ort::inputs![self.input_name.as_str() => tensor])
            .map_err(evaluation_error)?;
        output.resize_with(self.output_names.len(), Vec::new);
        output.truncate(self.output_names.len());
        for (name, destination) in self.output_names.iter().zip(output.iter_mut()) {
            let value = outputs.get(name).ok_or_else(|| {
                NativeVisionError::new(
                    "tensor_contract_mismatch",
                    format!("Missing output {name}"),
                    true,
                )
            })?;
            let (_shape, data) = value.try_extract_tensor::<f32>().map_err(|error| {
                NativeVisionError::new(
                    "tensor_contract_mismatch",
                    format!("Output {name} is not float32: {error}"),
                    true,
                )
            })?;
            destination.clear();
            destination.extend_from_slice(data);
        }
        Ok(())
    }

    pub fn device(&self) -> NativeVisionDevice {
        self.device
    }
}

#[cfg(all(test, target_os = "macos"))]
mod coreml_compat_tests {
    use super::*;
    use crate::video::smart_crop::vision_logic::{FACE_CANVAS_INPUT, FACE_CANVAS_OUTPUTS};
    use std::path::PathBuf;
    use std::time::Instant;

    fn model(path: &Path, input: &str, outputs: &[&str], accelerated: bool) -> Result<OrtVisionModel, NativeVisionError> {
        Ok(OrtVisionModel {
            session: OrtVisionModel::build(path, accelerated)?,
            input_name: input.to_owned(),
            output_names: outputs.iter().map(|name| (*name).to_owned()).collect(),
            device: if accelerated { NativeVisionDevice::CoreMl } else { NativeVisionDevice::Cpu },
        })
    }

    fn noise(len: usize, scale: f32) -> Vec<f32> {
        let mut state = 0x2545_f491u32;
        (0..len)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                (state % 1000) as f32 / 1000.0 * scale
            })
            .collect()
    }

    /// Compares CPU and Core ML outputs and times for one model; `run` evaluates a session.
    fn compare(
        name: &str,
        path: &Path,
        input: &str,
        outputs: &[&str],
        mut run: impl FnMut(&mut OrtVisionModel, &mut Vec<Vec<f32>>) -> Result<(), NativeVisionError>,
    ) {
        ensure_ort_loaded().expect("ORT");
        let mut cpu = model(path, input, outputs, false).expect("CPU session");
        let mut accelerated = match model(path, input, outputs, true) {
            Ok(session) => session,
            Err(error) => panic!("{name}: Core ML session failed: {error}"),
        };
        let (mut expected, mut actual) = (Vec::new(), Vec::new());
        let mut time = |session: &mut OrtVisionModel, out: &mut Vec<Vec<f32>>| {
            run(session, out).expect("warm-up");
            let started = Instant::now();
            for _ in 0..5 {
                run(session, out).expect("run");
            }
            started.elapsed() / 5
        };
        let cpu_time = time(&mut cpu, &mut expected);
        let coreml_time = time(&mut accelerated, &mut actual);
        let worst = expected
            .iter()
            .flatten()
            .zip(actual.iter().flatten())
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        let peak = expected.iter().flatten().fold(0.0f32, |m, v| m.max(v.abs()));
        eprintln!("{name}: CPU={cpu_time:?} CoreML={coreml_time:?} max_abs_diff={worst:.5} peak={peak:.3}");
    }

    #[test]
    #[ignore = "set OPEN_CLIPPER_COREML_MODEL_DIR to a folder with the converted macOS models"]
    fn converted_models_run_on_core_ml_like_cpu() {
        let dir = PathBuf::from(std::env::var("OPEN_CLIPPER_COREML_MODEL_DIR").unwrap());
        let (width, height) = (1536usize, 864usize);
        let pixels: Vec<u8> = noise(width * height * 3, 255.0).iter().map(|v| *v as u8).collect();
        compare(
            "yunet_fused_1536_landscape",
            &dir.join("yunet_fused_1536_landscape.onnx"),
            FACE_CANVAS_INPUT,
            &FACE_CANVAS_OUTPUTS,
            |session, out| session.evaluate_u8_into(&[1, height as i64, width as i64, 3], &pixels, out),
        );
        let size = 512usize;
        let frame = noise(size * size * 3, 255.0);
        compare(
            "movenet_multipose_lightning",
            &dir.join("movenet_multipose_lightning.onnx"),
            "input",
            &["output_0"],
            |session, out| session.evaluate_into(&[1, size as i64, size as i64, 3], &frame, out),
        );
        // YOLOX ships unconverted; it runs on Core ML with its dynamic batch.
        let yolox = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources/models/clipper-vision/yolox_s.onnx");
        let size = crate::video::smart_crop::vision_logic::YOLOX_INPUT_SIZE;
        for batch in [1usize, 8] {
            let images = noise(batch * 3 * size * size, 255.0);
            compare(
                &format!("yolox_s batch={batch}"),
                &yolox,
                "images",
                &["output"],
                |session, out| {
                    session.evaluate_into(&[batch as i64, 3, size as i64, size as i64], &images, out)
                },
            );
        }
    }
}
