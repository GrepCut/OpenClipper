#!/usr/bin/env python3
"""Fetches the native Core ML speech models for macOS (pinned Hugging Face revisions).

Through sherpa-onnx, Core ML cannot accelerate the ASR models: sherpa registers the
Core ML provider in NeuralNetwork format, which rejects fp16, and the int8 encoders
split into hundreds of partitions (slower than the CPU; Whisper's ~30x slower).
Native ML Programs run on the Neural Engine / GPU instead:

- Parakeet TDT 0.6B v3 (FluidInference, CC-BY-4.0): ~8x faster than sherpa int8 on
  the CPU, at least as accurate (src-tauri/src/transcription/parakeet_coreml.rs).
  `Encoder_v2` (int8 weights from fp16, FluidAudio issue #760) is published as `Encoder`.
- Whisper large-v3-turbo (WhisperKit `openai_whisper-large-v3-v20240930_626MB`, MIT):
  ~4-5x faster than sherpa int8 on the CPU with the same text
  (src-tauri/src/transcription/whisper_coreml.rs). It reads the tokens.txt of the
  sherpa model it sits next to.

The files go to the CDN's macOS subtree, `<models>/macos/<model>/`, next to the
sherpa model they accelerate; models_automation publishes them
(`npm run models:prepare:macos`). Each model's marker file is written last: the app
treats it as the sign of a complete package.

    python3 scripts/models/fetch-coreml-asr.py [parakeet|whisper ...] [--out MODELS_DIR]
"""
import argparse
import hashlib
import json
import shutil
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = ROOT / "public" / "models" / "macos"
MODELS = {
    "parakeet": {
        "repo": "FluidInference/parakeet-tdt-0.6b-v3-coreml",
        "revision": "7dd20fe6b1797d35f5e3307e8b1732d9a178edfe",
        "dir": "nemo-parakeet-tdt-0.6b-v3-int8",
        # remote path -> local name
        "packages": {
            "Preprocessor.mlmodelc": "Preprocessor.mlmodelc",
            "Encoder_v2.mlmodelc": "Encoder.mlmodelc",
            "Decoder.mlmodelc": "Decoder.mlmodelc",
            "JointDecision.mlmodelc": "JointDecision.mlmodelc",
        },
        "marker": ("parakeet_v3_vocab.json", "vocab.json"),
    },
    "whisper": {
        "repo": "argmaxinc/whisperkit-coreml",
        "revision": "0f63a7800b00dd0226abd051b906c246e1907482",
        "dir": "whisper-large-v3-turbo-dml",
        "packages": {
            f"openai_whisper-large-v3-v20240930_626MB/{name}": name
            for name in ("MelSpectrogram.mlmodelc", "AudioEncoder.mlmodelc", "TextDecoder.mlmodelc")
        },
        "marker": ("openai_whisper-large-v3-v20240930_626MB/generation_config.json", "generation_config.json"),
    },
}


def remote_files(model, folder):
    url = f"https://huggingface.co/api/models/{model['repo']}/tree/{model['revision']}/{folder}?recursive=true"
    with urllib.request.urlopen(url) as response:
        return [entry["path"] for entry in json.load(response) if entry["type"] == "file"]


def download(model, remote, local):
    local.parent.mkdir(parents=True, exist_ok=True)
    url = f"https://huggingface.co/{model['repo']}/resolve/{model['revision']}/{remote}"
    partial = local.with_name(local.name + ".part")
    with urllib.request.urlopen(url) as response, partial.open("wb") as out:
        shutil.copyfileobj(response, out, 1 << 20)
    partial.replace(local)
    digest = hashlib.sha256(local.read_bytes()).hexdigest()
    shown = local.relative_to(ROOT) if local.is_relative_to(ROOT) else local
    print(f"{local.stat().st_size:>11}  {digest[:16]}  {shown}")


def fetch(model, out):
    marker = out / model["marker"][1]
    marker.unlink(missing_ok=True)
    for remote_folder, local_folder in model["packages"].items():
        shutil.rmtree(out / local_folder, ignore_errors=True)
        for remote in remote_files(model, remote_folder):
            download(model, remote, out / local_folder / Path(remote).relative_to(remote_folder))
    download(model, model["marker"][0], marker)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("models", nargs="*", choices=list(MODELS), help="default: all")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="the macOS models root")
    args = parser.parse_args()
    for name in args.models or MODELS:
        fetch(MODELS[name], args.out / MODELS[name]["dir"])


if __name__ == "__main__":
    main()
