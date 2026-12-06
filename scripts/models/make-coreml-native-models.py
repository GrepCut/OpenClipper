#!/usr/bin/env python3
"""Writes native Core ML (ML Program, fp16) copies of the hot clipper-vision models.

ONNX Runtime's Core ML provider runs these graphs in fp32 and splits them around
casts and slices; a native fp16 ML Program runs the same network ~1.7x faster on
the GPU. Precision matches the fp16 models WinML already uses on Windows.

Run make-coreml-models.py first: the YuNet graphs are read from its output.

MoveNet and Light-ASD stay on ONNX Runtime: fp16 MoveNet moved 2% of keypoints
across their confidence thresholds, and Light-ASD (GRU) runs fastest on the CPU.

    python3 -m venv .venv
    .venv/bin/pip install onnx numpy onnxruntime onnx2torch torch==2.7.0 coremltools
    .venv/bin/python scripts/models/make-coreml-native-models.py [OUT_DIR]
    .venv/bin/python scripts/models/make-coreml-native-models.py --mdx public/models/uvr-mdx-net-voc-ft/UVR-MDX-NET-Voc_FT.onnx

`--mdx` converts the vocals model. The package goes to the CDN's macOS subtree,
`<models>/macos/uvr-mdx-net-voc-ft/`, the same layout vocals_isolate.rs reads and
models_automation publishes (`npm run models:prepare`).

Output names follow `coreml_output_name` in src-tauri/src/video/smart_crop/vision/coreml_model.rs.
"""
import sys
from pathlib import Path

import coremltools as ct
import numpy as np
import onnx
import onnxruntime as ort
import torch
from onnx import TensorProto, numpy_helper
from onnx2torch import convert as onnx_to_torch

ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "src-tauri" / "resources" / "models"
DEFAULT_OUT = MODELS / "clipper-vision-macos"
YOLOX_SIZE = 640
YOLOX_BATCHES = (1, 8)  # preprocess.rs only ever sends 1 or MAX_BATCH frames


def coreml_output_name(name):
    """Core ML names must be identifiers; it prefixes the rest with `var_`."""
    name = name.replace("-", "_").replace(".", "_")
    return name if name[0].isalpha() or name[0] == "_" else f"var_{name}"


def float_graph(model):
    """Core ML has no uint8 tensors: take the pixels as float (exact for 0..255),
    and lift fp16 weights to fp32 so the fp16 conversion below owns precision."""
    image = model.graph.input[0]
    image.type.tensor_type.elem_type = TensorProto.FLOAT
    for index, tensor in enumerate(model.graph.initializer):
        if tensor.data_type == TensorProto.FLOAT16:
            array = numpy_helper.to_array(tensor).astype(np.float32)
            model.graph.initializer[index].CopyFrom(numpy_helper.from_array(array, tensor.name))
    for node in model.graph.node:
        if node.op_type == "Cast":
            to = next(a.i for a in node.attribute if a.name == "to")
            if to in (TensorProto.FLOAT16, TensorProto.FLOAT):
                node.op_type = "Identity"
                del node.attribute[:]
    del model.graph.value_info[:]
    return model


def to_coreml(model, input_name, shapes, sample):
    traced = torch.jit.trace(onnx_to_torch(model).eval(), torch.from_numpy(sample))
    shape = ct.EnumeratedShapes(shapes=list(shapes)) if len(shapes) > 1 else shapes[0]
    return ct.convert(
        traced,
        inputs=[ct.TensorType(name=input_name, shape=shape)],
        outputs=[ct.TensorType(name=coreml_output_name(o.name)) for o in model.graph.output],
        compute_precision=ct.precision.FLOAT16,
        minimum_deployment_target=ct.target.macOS14,
        convert_to="mlprogram",
    )


def report(name, onnx_path, package, feeds, units=ct.ComputeUnit.CPU_AND_GPU):
    """Largest absolute difference against the original graph on the CPU, on the
    compute units the app uses (vision: GPU, where the Neural Engine is slower)."""
    mlmodel = ct.models.MLModel(str(package), compute_units=units)
    session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    reference = session.run(None, feeds)
    float_feeds = {k: v.astype(np.float32) for k, v in feeds.items()}
    actual = mlmodel.predict(float_feeds)
    worst = max(
        float(np.abs(actual[coreml_output_name(o.name)].reshape(r.shape) - r).max())
        for o, r in zip(session.get_outputs(), reference)
    )
    print(f"{name}: max |coreml fp16 - onnx cpu| = {worst:.4f}")


def convert_mdx(source):
    """UVR-MDX runs on the Neural Engine (MLComputeUnits::All in vocals_isolate.rs)."""
    source = Path(source)
    sample = np.random.default_rng(0).normal(0, 1, (1, 4, 3072, 256)).astype(np.float32)
    package = source.parent.parent / "macos" / source.parent.name / f"{source.stem}.mlpackage"
    package.parent.mkdir(parents=True, exist_ok=True)
    to_coreml(onnx.load(source), "input", [sample.shape], sample).save(package)
    report(source.stem, source, package, {"input": sample}, ct.ComputeUnit.ALL)
    print(f"-> {package}")


def main():
    if len(sys.argv) > 2 and sys.argv[1] == "--mdx":
        convert_mdx(sys.argv[2])
        return
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUT
    out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(0)

    yolox = MODELS / "clipper-vision" / "yolox_s.onnx"
    sample = rng.integers(0, 255, (1, 3, YOLOX_SIZE, YOLOX_SIZE)).astype(np.float32)
    shapes = [(batch, 3, YOLOX_SIZE, YOLOX_SIZE) for batch in YOLOX_BATCHES]
    mlmodel = to_coreml(onnx.load(yolox), "images", shapes, sample)
    mlmodel.save(out / "yolox_s.mlpackage")
    report("yolox_s", yolox, out / "yolox_s.mlpackage", {"images": sample})

    # (source graph, input name, whether the source takes uint8 pixels)
    graphs = [
        (DEFAULT_OUT / "yunet_fused_1536.onnx", "image", True),
        (DEFAULT_OUT / "yunet_fused_1536_landscape.onnx", "image", True),
        (DEFAULT_OUT / "yunet_fused_1536_portrait.onnx", "image", True),
        (MODELS / "clipper-vision" / "yunet_384.onnx", "input", False),
        (MODELS / "clipper-vision" / "yunet_960.onnx", "input", False),
    ]
    for source, input_name, uint8 in graphs:
        name = source.stem
        model = onnx.load(source)
        dims = [d.dim_value for d in model.graph.input[0].type.tensor_type.shape.dim]
        pixels = rng.integers(0, 255, dims).astype(np.uint8 if uint8 else np.float32)
        mlmodel = to_coreml(float_graph(model), input_name, [tuple(dims)], pixels.astype(np.float32))
        mlmodel.save(out / f"{name}.mlpackage")
        report(name, source, out / f"{name}.mlpackage", {input_name: pixels})

if __name__ == "__main__":
    main()
