#!/usr/bin/env python3
"""Writes Core ML friendly copies of the clipper-vision models used on macOS.

The Core ML execution provider (ML Program) rejects pooling/conv nodes that lack an
explicit `pads` attribute and nodes that use `auto_pad`. The graphs are otherwise
unchanged: this script only makes the implicit padding explicit, so the CPU result is
identical. The Windows models are never modified.

    python3 -m venv .venv && .venv/bin/pip install onnx numpy
    .venv/bin/python scripts/models/make-coreml-models.py [OUT_DIR]

MoveNet is exported with a fixed 512x512 input (MOVENET_INPUT_SIZE) because SAME padding
with stride 2 depends on the input size.
"""
import math
import sys
from pathlib import Path

import onnx
from onnx import helper, shape_inference

ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "src-tauri" / "resources" / "models" / "clipper-vision"
DEFAULT_OUT = ROOT / "src-tauri" / "resources" / "models" / "clipper-vision-macos"
MOVENET_SIZE = 512
SPATIAL_OPS = {"Conv", "AveragePool", "MaxPool"}


def attr(node, name):
    for a in node.attribute:
        if a.name == name:
            return helper.get_attribute_value(a)
    return None


def set_attr(node, name, value):
    for a in list(node.attribute):
        if a.name == name:
            node.attribute.remove(a)
    node.attribute.append(helper.make_attribute(name, value))


def shapes(graph):
    result = {}
    for value in list(graph.value_info) + list(graph.input) + list(graph.output):
        dims = value.type.tensor_type.shape.dim
        if dims and all(d.HasField("dim_value") for d in dims):
            result[value.name] = [d.dim_value for d in dims]
    return result


def weight_kernel(node, graph):
    initializers = {i.name: i for i in graph.initializer}
    weights = initializers.get(node.input[1])
    return list(weights.dims[2:]) if weights is not None else None


def explicit_padding(model):
    graph = model.graph
    known = shapes(graph)
    fixed = 0
    for node in graph.node:
        if node.op_type not in SPATIAL_OPS:
            continue
        kernel = attr(node, "kernel_shape") or weight_kernel(node, graph)
        rank = len(kernel) if kernel else 2
        auto_pad = attr(node, "auto_pad")
        auto_pad = auto_pad.decode() if isinstance(auto_pad, bytes) else auto_pad
        if auto_pad in ("SAME_UPPER", "SAME_LOWER"):
            data = known.get(node.input[0])
            if data is None or kernel is None:
                raise SystemExit(f"{node.name}: cannot size SAME padding without static shapes")
            strides = attr(node, "strides") or [1] * rank
            dilations = attr(node, "dilations") or [1] * rank
            begin, end = [], []
            for axis in range(rank):
                size = data[2 + axis]
                out = math.ceil(size / strides[axis])
                span = (kernel[axis] - 1) * dilations[axis] + 1
                total = max((out - 1) * strides[axis] + span - size, 0)
                small, large = total // 2, total - total // 2
                first, second = (small, large) if auto_pad == "SAME_UPPER" else (large, small)
                begin.append(first)
                end.append(second)
            set_attr(node, "pads", begin + end)
            set_attr(node, "auto_pad", b"NOTSET")
            fixed += 1
        elif attr(node, "pads") is None:
            set_attr(node, "pads", [0] * (2 * rank))
            fixed += 1
    return fixed


def convert(name, size=None):
    model = onnx.load(MODELS / f"{name}.onnx")
    if size:
        dims = model.graph.input[0].type.tensor_type.shape.dim
        dims[1].dim_value = dims[2].dim_value = size
        for out in model.graph.output:
            for dim in out.type.tensor_type.shape.dim:
                dim.Clear()
        del model.graph.value_info[:]
        model = shape_inference.infer_shapes(model, strict_mode=True, data_prop=True)
    fixed = explicit_padding(model)
    onnx.checker.check_model(model)
    return model, fixed


def main():
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUT
    out.mkdir(parents=True, exist_ok=True)
    for name, size in [
        ("yunet_fused_1536", None),
        ("yunet_fused_1536_landscape", None),
        ("yunet_fused_1536_portrait", None),
        ("movenet_multipose_lightning", MOVENET_SIZE),
    ]:
        model, fixed = convert(name, size)
        onnx.save(model, out / f"{name}.onnx")
        print(f"{name}: {fixed} nodes made explicit -> {out / (name + '.onnx')}")


if __name__ == "__main__":
    main()
