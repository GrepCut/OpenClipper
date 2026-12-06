use sha2::{Digest, Sha256};
use std::{fs, path::Path};

fn verify_youtube_solver() {
    const ASSETS: [(&str, &str); 2] = [
        ("yt.solver.core.min.js", "18da6ce0758b416e7ae645084f4f8801f9f9d59d6c477c05eaa0ff94ebd8cc00"),
        ("yt.solver.lib.min.js", "c55987fe697e5b9ee18830163f7af85327e9bb5c3e674b969d38c8d205eaa577"),
    ];
    for (name, expected) in ASSETS {
        let path = Path::new("vendor/yt-dlp-ejs").join(name);
        println!("cargo:rerun-if-changed={}", path.display());
        let bytes = fs::read(&path).unwrap_or_else(|error| {
            panic!("Cannot read YouTube solver {}: {error}", path.display())
        });
        assert_eq!(format!("{:x}", Sha256::digest(bytes)), expected, "{name}: solver SHA-256 mismatch");
    }
}

fn verify_clipper_vision_models() {
    let root = Path::new("resources/models/clipper-vision");
    let manifest_path = root.join("manifest.json");
    println!("cargo:rerun-if-changed={}", manifest_path.display());
    let manifest_bytes = fs::read(&manifest_path)
        .unwrap_or_else(|error| panic!("Cannot read {}: {error}", manifest_path.display()));
    let manifest: serde_json::Value = serde_json::from_slice(&manifest_bytes)
        .unwrap_or_else(|error| panic!("Invalid {}: {error}", manifest_path.display()));
    let models = manifest["models"]
        .as_object()
        .expect("clipper vision manifest must contain a models object");
    for (name, model) in models {
        let file_name = model["onnxFile"]
            .as_str()
            .unwrap_or_else(|| panic!("{name}: missing onnxFile"));
        let expected = model["onnxSha256"]
            .as_str()
            .unwrap_or_else(|| panic!("{name}: missing onnxSha256"));
        let path = root.join(file_name);
        println!("cargo:rerun-if-changed={}", path.display());
        let bytes = fs::read(&path).unwrap_or_else(|error| {
            panic!("Cannot read bundled model {}: {error}", path.display())
        });
        let actual = format!("{:x}", Sha256::digest(bytes));
        assert_eq!(actual, expected, "{name}: bundled ONNX SHA-256 mismatch");
        if let (Some(label_file), Some(label_hash)) =
            (model["labelFile"].as_str(), model["labelSha256"].as_str())
        {
            let label_path = root.join(label_file);
            println!("cargo:rerun-if-changed={}", label_path.display());
            let label_bytes = fs::read(&label_path).unwrap_or_else(|error| {
                panic!(
                    "Cannot read bundled label file {}: {error}",
                    label_path.display()
                )
            });
            assert_eq!(
                format!("{:x}", Sha256::digest(label_bytes)),
                label_hash,
                "{name}: bundled label SHA-256 mismatch"
            );
        }
    }
}

fn verify_sherpa_directml_libs() {
    println!("cargo:rerun-if-env-changed=SHERPA_ONNX_LIB_DIR");

    let lib_dir = match std::env::var("SHERPA_ONNX_LIB_DIR") {
        Ok(path) if !path.trim().is_empty() => Path::new(&path).to_path_buf(),
        _ => {
            println!(
                "cargo:warning=Parakeet uses CPU-only sherpa-onnx prebuilds. \
                 For DirectML on Windows run: npm run sherpa:directml"
            );
            return;
        }
    };

    let marker = lib_dir.join("sherpa-onnx-c-api.lib");
    if marker.is_file() {
        sync_sherpa_directml_dlls(&lib_dir);
        println!(
            "cargo:warning=Parakeet DirectML: using sherpa-onnx libs from {}",
            lib_dir.display()
        );
        return;
    }

    println!(
        "cargo:warning=SHERPA_ONNX_LIB_DIR is set but sherpa-onnx-c-api.lib is missing at {}. \
         Run: npm run sherpa:directml — then cargo clean && npm run tauri:dev.",
        lib_dir.display()
    );
}

/// Cargo links against the custom DirectML import libraries, but Windows loads
/// DLLs from beside the executable. Keep that directory in sync so a stale
/// CPU-only sherpa-onnx.dll cannot silently win at runtime.
fn sync_sherpa_directml_dlls(lib_dir: &Path) {
    let Ok(out_dir) = std::env::var("OUT_DIR") else {
        return;
    };
    let Some(profile_dir) = Path::new(&out_dir).ancestors().nth(3) else {
        println!(
            "cargo:warning=Cannot locate the Cargo profile directory for DirectML DLL staging"
        );
        return;
    };

    let entries = match fs::read_dir(lib_dir) {
        Ok(entries) => entries,
        Err(error) => {
            println!(
                "cargo:warning=Cannot read DirectML library directory {}: {error}",
                lib_dir.display()
            );
            return;
        }
    };

    for entry in entries.flatten() {
        let source = entry.path();
        let is_dll = source
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("dll"));
        if !is_dll {
            continue;
        }
        println!("cargo:rerun-if-changed={}", source.display());
        let destination = profile_dir.join(entry.file_name());
        if let Err(error) = fs::copy(&source, &destination) {
            println!(
                "cargo:warning=Cannot stage DirectML DLL {} to {}: {error}",
                source.display(),
                destination.display()
            );
        }
    }
}

/// Stage ORT 1.23 DirectML as `onnxruntime_ort.dll` so Demucs (`ort` crate) does
/// not pick up sherpa's ORT 1.14 `onnxruntime.dll` beside the exe.
fn sync_ort_directml_dll() {
    let Ok(out_dir) = std::env::var("OUT_DIR") else {
        return;
    };
    let Some(profile_dir) = Path::new(&out_dir).ancestors().nth(3) else {
        println!(
            "cargo:warning=Cannot locate the Cargo profile directory for ORT 1.23 staging"
        );
        return;
    };

    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("third_party")
        .join("onnxruntime-directml")
        .join("1.23.0")
        .join("runtimes")
        .join("win-x64")
        .join("native")
        .join("onnxruntime.dll");
    println!("cargo:rerun-if-changed={}", source.display());

    if !source.is_file() {
        println!(
            "cargo:warning=Demucs ORT 1.23 missing at {}. \
             Place Microsoft.ML.OnnxRuntime.DirectML 1.23.0 under third_party/onnxruntime-directml.",
            source.display()
        );
        return;
    }

    let destination = profile_dir.join("onnxruntime_ort.dll");
    if let Err(error) = fs::copy(&source, &destination) {
        println!(
            "cargo:warning=Cannot stage ORT 1.23 to {}: {error}",
            destination.display()
        );
    }
}

fn stage_macos_libraries() {
    let runtime = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../third_party/macos-arm64/runtime");
    println!("cargo:rerun-if-changed={}", runtime.display());
    println!("cargo:rustc-link-arg=-Wl,-rpath,@loader_path");
    println!("cargo:rustc-link-arg=-Wl,-rpath,@loader_path/../Frameworks");
    println!("cargo:rustc-link-arg=-Wl,-rpath,@loader_path/..");
    let out_dir = std::env::var_os("OUT_DIR").expect("OUT_DIR");
    let profile_name = std::env::var_os("PROFILE").expect("PROFILE");
    let profile = Path::new(&out_dir)
        .ancestors()
        .find(|path| path.file_name() == Some(profile_name.as_os_str()))
        .expect("Cargo profile directory");
    stage_files(&runtime, profile);
    let models = Path::new("resources/models/clipper-vision");
    stage_files(models, &profile.join(models));
    let variants = Path::new("resources/models/clipper-vision-macos");
    println!("cargo:rerun-if-changed={}", variants.display());
    if variants.is_dir() {
        stage_files(variants, &profile.join(variants));
    }
}

fn stage_files(source: &Path, destination: &Path) {
    fs::create_dir_all(destination).expect("Cannot create staging directory");
    for entry in fs::read_dir(source).expect("Cannot read staging source") {
        let entry = entry.expect("Runtime resource");
        let target = destination.join(entry.file_name());
        // Core ML packages (*.mlpackage) are directories.
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            stage_files(&entry.path(), &target);
            continue;
        }
        if target.metadata().ok().zip(entry.metadata().ok()).is_some_and(|(old, new)| {
            old.len() == new.len() && old.modified().ok() >= new.modified().ok()
        }) {
            continue;
        }
        let temporary = target.with_extension("stage-tmp");
        fs::copy(entry.path(), &temporary).expect("Cannot stage runtime resource");
        fs::rename(&temporary, &target).expect("Cannot install runtime resource");
    }
}

fn main() {
    verify_clipper_vision_models();
    verify_youtube_solver();
    let target = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target == "macos" {
        stage_macos_libraries();
    }
    if target == "windows" {
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
        println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
        verify_sherpa_directml_libs();
        sync_ort_directml_dll();
        println!("cargo:rerun-if-env-changed=FFMPEG_DIR");
        if let Some(directory) = std::env::var_os("FFMPEG_DIR") {
            println!("cargo:rustc-link-search=native={}", Path::new(&directory).join("lib").display());
        }
        println!("cargo:rustc-link-lib=static=avcodec");
        println!("cargo:rustc-link-lib=static=avdevice");
        println!("cargo:rustc-link-lib=static=avfilter");
        println!("cargo:rustc-link-lib=static=avformat");
        println!("cargo:rustc-link-lib=static=avutil");
        println!("cargo:rustc-link-lib=static=swresample");
        println!("cargo:rustc-link-lib=static=swscale");

        println!("cargo:rustc-link-lib=ole32");
        println!("cargo:rustc-link-lib=oleaut32");
        println!("cargo:rustc-link-lib=strmiids");
        println!("cargo:rustc-link-lib=secur32");
        println!("cargo:rustc-link-lib=ws2_32");
        println!("cargo:rustc-link-lib=bcrypt");
        println!("cargo:rustc-link-lib=user32");
        println!("cargo:rustc-link-lib=mfplat");
        println!("cargo:rustc-link-lib=mfuuid");
        println!("cargo:rustc-link-lib=gdi32");
        println!("cargo:rustc-link-lib=advapi32");
    }
    tauri_build::build()
}
