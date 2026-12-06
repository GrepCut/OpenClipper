# macOS-only CDN models

Mirrors `v1/models/macos/` on the model CDN. Each folder sits next to the
cross-platform model it accelerates (`../<model>/`), and the Tauri app keeps the
same layout in its local model cache.

| Folder | Contents | Used by |
|---|---|---|
| `uvr-mdx-net-voc-ft/` | `UVR-MDX-NET-Voc_FT.mlpackage`: the vocals model as an fp16 Core ML ML Program (Neural Engine) | `src-tauri/src/transcription/vocals_isolate.rs` |
| `nemo-parakeet-tdt-0.6b-v3-int8/` | Parakeet TDT v3 as compiled ML Programs (`Preprocessor`, `Encoder`, `Decoder`, `JointDecision` `.mlmodelc`) + `vocab.json`, from FluidInference (CC-BY-4.0); ~8x faster than sherpa int8 on the CPU | `src-tauri/src/transcription/parakeet_coreml.rs` |
| `whisper-large-v3-turbo-dml/` | Whisper large-v3-turbo as compiled ML Programs (`MelSpectrogram`, `AudioEncoder`, `TextDecoder` `.mlmodelc`, WhisperKit `_626MB` export, MIT) + `generation_config.json`; reads `../../whisper-large-v3-turbo-dml/tokens.txt`; ~4-5x faster than sherpa int8 on the CPU | `src-tauri/src/transcription/whisper_coreml.rs` |

Fetch Parakeet and Whisper (pinned Hugging Face revisions, no dependencies):

```sh
python3 scripts/models/fetch-coreml-asr.py            # or: ... parakeet / ... whisper
```

Generate the vocals package (needs `../uvr-mdx-net-voc-ft/UVR-MDX-NET-Voc_FT.onnx`):

```sh
python3 -m venv .venv
.venv/bin/pip install onnx numpy onnxruntime onnx2torch torch==2.7.0 coremltools
.venv/bin/python scripts/models/make-coreml-native-models.py --mdx public/models/uvr-mdx-net-voc-ft/UVR-MDX-NET-Voc_FT.onnx
```

Publish with `npm run models:prepare:macos` (`models_automation/README.md`).
The app downloads these files on demand and falls back to ONNX Runtime /
sherpa-onnx when they are missing.
