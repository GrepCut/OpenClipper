use std::path::{Path, PathBuf};

pub struct VisionResourcePaths {
    /// Bundled clipper-vision directory; face view files resolve against it.
    pub models: PathBuf,
    pub pose: PathBuf,
    pub yolox: PathBuf,
    pub yolox_labels: PathBuf,
}

pub fn resource_paths(resource_dir: &Path) -> VisionResourcePaths {
    let root = resource_dir.join("resources/models/clipper-vision");
    VisionResourcePaths {
        pose: model_file(&root, "movenet_multipose_lightning.onnx"),
        yolox: root.join("yolox_s.onnx"),
        yolox_labels: root.join("coco80.txt"),
        models: root,
    }
}

/// The optional fp16 sibling of an fp32 model file ("x.onnx" → "x.fp16.onnx").
pub fn fp16_variant_path(model_path: &Path) -> PathBuf {
    model_path.with_extension("fp16.onnx")
}

/// Path of a clipper-vision model file under `root`. On macOS the face-canvas and pose
/// graphs have Core ML friendly copies (explicit padding, see
/// scripts/models/make-coreml-models.py) in the sibling `clipper-vision-macos` folder.
/// Other platforms always use the original file.
pub fn model_file(root: &Path, file: &str) -> PathBuf {
    #[cfg(target_os = "macos")]
    if file.starts_with("yunet_fused_1536") || file.starts_with("movenet_multipose") {
        if let Some(variant) = root
            .parent()
            .map(|models| models.join("clipper-vision-macos").join(file))
            .filter(|path| path.is_file())
        {
            return variant;
        }
    }
    root.join(file)
}
