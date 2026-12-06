//! UVR-MDX-NET-Voc_FT (ONNX) — isolate vocals before ASR.
//! Host STFT → ORT spectrogram core → iSTFT (UVR / audio-separator convention).

use crate::infra::model_cache::download_model_file_to_cache;
use crate::infra::ort_runtime::ensure_ort_loaded;
use crate::transcription::types::TranscriptionError;
use ort::session::Session;
use ort::value::TensorRef;
use realfft::num_complex::Complex;
use realfft::RealFftPlanner;
use std::{
    f32::consts::PI,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};

const MODEL_DIR_NAME: &str = "uvr-mdx-net-voc-ft";
const MODEL_CDN_PREFIX: &str = "/models/uvr-mdx-net-voc-ft";
const ONNX_FILE: &str = "UVR-MDX-NET-Voc_FT.onnx";
const REQUIRED_FILES: [&str; 2] = ["config.json", ONNX_FILE];

const SAMPLE_RATE: u32 = 44_100;
const ASR_SAMPLE_RATE: u32 = 16_000;
const N_FFT: usize = 7_680;
const HOP: usize = 1_024;
const DIM_F: usize = 3_072;
const DIM_T: usize = 256;
const DIM_C: usize = 4;
const N_BINS: usize = N_FFT / 2 + 1;
const CHUNK_SIZE: usize = HOP * (DIM_T - 1);
const TRIM: usize = N_FFT / 2;
const GEN_SIZE: usize = CHUNK_SIZE - 2 * TRIM;

static DOWNLOAD_LOCK: Mutex<()> = Mutex::new(());
static SESSION_CACHE: Mutex<Option<CachedSession>> = Mutex::new(None);
static HANN_WINDOW: OnceLock<Vec<f32>> = OnceLock::new();
#[cfg(target_os = "macos")]
static NATIVE_PACKAGE_FETCH: AtomicBool = AtomicBool::new(false);

/// Drops the cached ORT session so ASR models can use GPU memory without contention.
pub fn release_cached_session() {
    if let Ok(mut cache) = SESSION_CACHE.lock() {
        *cache = None;
    }
}

struct CachedSession {
    onnx_path: PathBuf,
    session: MdxSession,
    provider: String,
}

pub fn model_dir(app: &AppHandle) -> Result<PathBuf, String> {
    for key in ["OPEN_CLIPPER_VOCALS_MODEL_DIR", "OPEN_CLIPPER_DEMUCS_MODEL_DIR"] {
        if let Ok(override_dir) = std::env::var(key) {
            let path = PathBuf::from(override_dir);
            if installed(&path) {
                return Ok(path);
            }
        }
    }

    let app_data = app
        .path()
        .app_data_dir()
        .map(|dir| dir.join("models").join(MODEL_DIR_NAME))
        .map_err(|error| format!("Cannot resolve vocals model directory: {error}"))?;
    if installed(&app_data) {
        return Ok(app_data);
    }

    #[cfg(debug_assertions)]
    {
        let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("public")
            .join("models")
            .join(MODEL_DIR_NAME);
        if installed(&dev) {
            return Ok(dev);
        }
    }

    Ok(app_data)
}

fn installed(path: &Path) -> bool {
    REQUIRED_FILES.iter().all(|file| path.join(file).is_file())
}

fn force_cpu() -> bool {
    std::env::var("OPEN_CLIPPER_VOCALS_CPU").ok().as_deref() == Some("1")
        || std::env::var("OPEN_CLIPPER_DEMUCS_CPU").ok().as_deref() == Some("1")
}

fn prefer_directml() -> bool {
    #[cfg(windows)]
    {
        !force_cpu()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VocalsIsolateModelStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub provider: Option<String>,
}

pub fn model_status(app: &AppHandle) -> Result<VocalsIsolateModelStatus, String> {
    let path = model_dir(app)?;
    let is_installed = installed(&path);
    Ok(VocalsIsolateModelStatus {
        installed: is_installed,
        path: is_installed.then(|| path.display().to_string()),
        provider: is_installed.then(|| {
            if cfg!(target_os = "macos") && !force_cpu() {
                "Core ML / CPU".to_owned()
            } else if prefer_directml() {
                "GPU (DirectML)".to_owned()
            } else {
                "CPU".to_owned()
            }
        }),
    })
}

pub fn download_and_install_model(app: &AppHandle) -> Result<PathBuf, String> {
    let _guard = DOWNLOAD_LOCK
        .lock()
        .map_err(|_| "Vocals model download lock poisoned".to_string())?;
    let path = model_dir(app)?;
    fs::create_dir_all(&path)
        .map_err(|error| format!("Failed to create vocals model directory: {error}"))?;

    for file in REQUIRED_FILES {
        let local = path.join(file);
        let remote = format!("{MODEL_CDN_PREFIX}/{file}");
        download_model_file_to_cache(app, &local, &remote)
            .map_err(|error| format!("Failed to download {file}: {error}"))?;
    }

    if !installed(&path) {
        return Err("Vocals model is missing required files after download".to_string());
    }
    #[cfg(target_os = "macos")]
    download_native_package(app, &path);
    Ok(path)
}

/// The native Core ML copy of the model. Local storage mirrors the CDN layout:
/// `models/uvr-mdx-net-voc-ft/` holds the ONNX model and
/// `models/macos/uvr-mdx-net-voc-ft/` the macOS-only package.
#[cfg(target_os = "macos")]
fn native_package(model_dir: &Path) -> Option<PathBuf> {
    let package = model_dir
        .parent()?
        .join("macos")
        .join(model_dir.file_name()?)
        .join(ONNX_FILE)
        .with_extension("mlpackage");
    Some(package)
}

/// `Manifest.json` is fetched last, so it marks a fully downloaded package.
#[cfg(target_os = "macos")]
fn package_complete(package: &Path) -> bool {
    package.join("Manifest.json").is_file()
}

/// Best effort: fetches the Core ML package files listed in the CDN manifest.
/// Without them (offline, or not yet published) isolation runs on ONNX Runtime.
#[cfg(target_os = "macos")]
fn download_native_package(app: &AppHandle, model_dir: &Path) {
    let Some(models_root) = model_dir.parent() else {
        return;
    };
    let prefix = format!("models/macos/{MODEL_DIR_NAME}/");
    let mut files = match crate::infra::model_cache::manifest_paths_under(&prefix) {
        Ok(files) => files,
        Err(error) => {
            log::info!("Vocals Core ML package not fetched: {error}");
            return;
        }
    };
    files.sort_by_key(|path| path.ends_with("/Manifest.json"));
    for remote in files {
        let Some(relative) = remote.strip_prefix("models/") else {
            continue;
        };
        let local = models_root.join(relative);
        if let Err(error) = download_model_file_to_cache(app, &local, &format!("/{remote}")) {
            log::warn!("Vocals Core ML package download failed for {remote}: {error}");
            return;
        }
    }
}

pub fn delete_model(app: &AppHandle) -> Result<(), String> {
    let path = model_dir(app)?;
    if path.exists() {
        fs::remove_dir_all(&path)
            .map_err(|error| format!("Failed to delete vocals model: {error}"))?;
    }
    let mut cache = SESSION_CACHE
        .lock()
        .map_err(|_| "Session cache lock poisoned".to_string())?;
    *cache = None;
    Ok(())
}

fn hann_periodic(n_fft: usize) -> Vec<f32> {
    (0..n_fft)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / n_fft as f32).cos()))
        .collect()
}

fn hann() -> &'static [f32] {
    HANN_WINDOW.get_or_init(|| hann_periodic(N_FFT)).as_slice()
}

fn reflect_pad(input: &[f32], pad: usize) -> Vec<f32> {
    if pad == 0 {
        return input.to_vec();
    }
    let n = input.len();
    if n == 0 {
        return vec![0.0; pad * 2];
    }
    if n == 1 {
        return vec![input[0]; pad * 2 + 1];
    }
    let mut out = vec![0.0f32; n + pad * 2];
    for i in 0..pad {
        let src = (i + 1).min(n - 1);
        out[pad - 1 - i] = input[src];
    }
    out[pad..pad + n].copy_from_slice(input);
    for i in 0..pad {
        let src = n.saturating_sub(2).saturating_sub(i);
        out[pad + n + i] = input[src];
    }
    out
}

fn stft_channel(
    samples: &[f32],
    planner: &mut RealFftPlanner<f32>,
    spectrum: &mut [f32],
) -> Result<(), String> {
    // samples length == CHUNK_SIZE; torch center=True → reflect pad TRIM each side.
    let padded = reflect_pad(samples, TRIM);
    let r2c = planner.plan_fft_forward(N_FFT);
    let mut scratch = r2c.make_scratch_vec();
    let window = hann();
    debug_assert_eq!(padded.len(), CHUNK_SIZE + N_FFT);

    for t in 0..DIM_T {
        let start = t * HOP;
        let mut frame = vec![0.0f32; N_FFT];
        for i in 0..N_FFT {
            frame[i] = padded[start + i] * window[i];
        }
        let mut complex = r2c.make_output_vec();
        r2c.process_with_scratch(&mut frame, &mut complex, &mut scratch)
            .map_err(|error| format!("STFT RFFT: {error}"))?;
        for f in 0..DIM_F {
            let bin = &complex[f];
            // Plane layout later packs re/im; store interleaved per-frame for now as [re,im] at (f,t)
            let base = (f * DIM_T + t) * 2;
            spectrum[base] = bin.re;
            spectrum[base + 1] = bin.im;
        }
    }
    Ok(())
}

fn pack_stereo_spectrogram(left_spec: &[f32], right_spec: &[f32]) -> Vec<f32> {
    // ONNX [1, 4, DIM_F, DIM_T] — L_re, L_im, R_re, R_im
    let mut out = vec![0.0f32; DIM_C * DIM_F * DIM_T];
    for f in 0..DIM_F {
        for t in 0..DIM_T {
            let src = (f * DIM_T + t) * 2;
            let dst_t = f * DIM_T + t;
            out[0 * DIM_F * DIM_T + dst_t] = left_spec[src];
            out[1 * DIM_F * DIM_T + dst_t] = left_spec[src + 1];
            out[2 * DIM_F * DIM_T + dst_t] = right_spec[src];
            out[3 * DIM_F * DIM_T + dst_t] = right_spec[src + 1];
        }
    }
    // UVR zeros the lowest 3 bins to reduce rumble.
    for c in 0..DIM_C {
        for f in 0..3.min(DIM_F) {
            for t in 0..DIM_T {
                out[c * DIM_F * DIM_T + f * DIM_T + t] = 0.0;
            }
        }
    }
    out
}

fn istft_channel(
    // planes: re and im as [DIM_F * DIM_T] each (freq-major, then time)
    re: &[f32],
    im: &[f32],
    planner: &mut RealFftPlanner<f32>,
) -> Result<Vec<f32>, String> {
    let c2r = planner.plan_fft_inverse(N_FFT);
    let mut scratch = c2r.make_scratch_vec();
    let window = hann();
    let padded_len = CHUNK_SIZE + N_FFT;
    let mut acc = vec![0.0f32; padded_len];
    let mut w_acc = vec![0.0f32; padded_len];

    for t in 0..DIM_T {
        let mut spectrum = c2r.make_input_vec();
        for f in 0..N_BINS {
            if f < DIM_F {
                let idx = f * DIM_T + t;
                spectrum[f] = Complex {
                    re: re[idx],
                    im: im[idx],
                };
            } else {
                spectrum[f] = Complex { re: 0.0, im: 0.0 };
            }
        }
        // realfft requires purely-real DC / Nyquist bins.
        spectrum[0].im = 0.0;
        if let Some(nyquist) = spectrum.last_mut() {
            nyquist.im = 0.0;
        }
        let mut frame = c2r.make_output_vec();
        c2r.process_with_scratch(&mut spectrum, &mut frame, &mut scratch)
            .map_err(|error| format!("iSTFT IRFFT: {error}"))?;
        // Match torch.istft (normalized=False): scale by 1/n_fft.
        let scale = 1.0 / N_FFT as f32;
        let start = t * HOP;
        for i in 0..N_FFT {
            let w = window[i];
            acc[start + i] += frame[i] * scale * w;
            w_acc[start + i] += w * w;
        }
    }

    let mut out = vec![0.0f32; CHUNK_SIZE];
    for i in 0..CHUNK_SIZE {
        let idx = i + TRIM;
        let denom = w_acc[idx].max(1e-8);
        out[i] = acc[idx] / denom;
    }
    Ok(out)
}

fn unpack_and_istft(
    pred: &[f32],
    planner: &mut RealFftPlanner<f32>,
) -> Result<(Vec<f32>, Vec<f32>), String> {
    let plane = DIM_F * DIM_T;
    if pred.len() < DIM_C * plane {
        return Err(format!(
            "Unexpected MDX output size: {} (need {})",
            pred.len(),
            DIM_C * plane
        ));
    }
    let l_re = &pred[0 * plane..1 * plane];
    let l_im = &pred[1 * plane..2 * plane];
    let r_re = &pred[2 * plane..3 * plane];
    let r_im = &pred[3 * plane..4 * plane];
    let left = istft_channel(l_re, l_im, planner)?;
    let right = istft_channel(r_re, r_im, planner)?;
    Ok((left, right))
}

fn read_wav_f32(path: &Path) -> Result<(Vec<f32>, u32, u16), String> {
    let mut reader = hound::WavReader::open(path)
        .map_err(|error| format!("Failed to open WAV: {error}"))?;
    let spec = reader.spec();
    let samples: Result<Vec<f32>, _> = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples::<f32>().collect(),
        hound::SampleFormat::Int => {
            let max = super::wav_pcm::int_sample_scale(spec.bits_per_sample);
            reader
                .samples::<i32>()
                .map(|s| s.map(|v| v as f32 / max))
                .collect()
        }
    };
    let interleaved = samples.map_err(|error| format!("Failed to read WAV samples: {error}"))?;
    Ok((interleaved, spec.sample_rate, spec.channels))
}

fn write_wav_f32_mono(path: &Path, samples: &[f32], sample_rate: u32) -> Result<(), String> {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::create(path, spec)
        .map_err(|error| format!("Failed to create WAV: {error}"))?;
    for &sample in samples {
        let clipped = sample.clamp(-1.0, 1.0);
        let i = (clipped * i16::MAX as f32).round() as i16;
        writer
            .write_sample(i)
            .map_err(|error| format!("Failed to write WAV sample: {error}"))?;
    }
    writer
        .finalize()
        .map_err(|error| format!("Failed to finalize WAV: {error}"))?;
    Ok(())
}

fn interleaved_to_planar_stereo(interleaved: &[f32], channels: u16) -> (Vec<f32>, Vec<f32>) {
    if channels == 1 {
        return (interleaved.to_vec(), interleaved.to_vec());
    }
    let frames = interleaved.len() / channels as usize;
    let mut left = Vec::with_capacity(frames);
    let mut right = Vec::with_capacity(frames);
    for frame in 0..frames {
        let base = frame * channels as usize;
        left.push(interleaved[base]);
        right.push(if channels as usize > 1 {
            interleaved[base + 1]
        } else {
            interleaved[base]
        });
    }
    (left, right)
}

fn resample_linear(input: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
    if from_rate == to_rate || input.is_empty() {
        return input.to_vec();
    }
    let out_len = ((input.len() as u64 * to_rate as u64) / from_rate as u64).max(1) as usize;
    let mut out = vec![0.0f32; out_len];
    let scale = (input.len() - 1) as f64 / (out_len - 1).max(1) as f64;
    for (i, sample) in out.iter_mut().enumerate() {
        let src = i as f64 * scale;
        let idx = src.floor() as usize;
        let frac = (src - idx as f64) as f32;
        let a = input[idx];
        let b = input.get(idx + 1).copied().unwrap_or(a);
        *sample = a + (b - a) * frac;
    }
    out
}

fn stereo_to_mono(left: &[f32], right: &[f32]) -> Vec<f32> {
    left.iter()
        .zip(right.iter())
        .map(|(l, r)| (l + r) * 0.5)
        .collect()
}

fn build_session(
    onnx_path: &Path,
    provider: Option<ort::ep::ExecutionProviderDispatch>,
) -> Result<Session, String> {
    let error = |error: ort::Error| format!("MDX ONNX session: {error}");
    let builder = Session::builder()
        .map_err(error)?
        .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Level3)
        .map_err(|e| e.to_string())?;
    let mut builder = if let Some(provider) = provider {
        builder.with_execution_providers([provider]).map_err(|e| e.to_string())?
    } else {
        builder
    };
    builder.commit_from_file(onnx_path).map_err(error)
}

/// ONNX Runtime, or on macOS a native Core ML copy of the model (fp16 ML Program,
/// see scripts/models/make-coreml-native-models.py) when one sits next to the ONNX file.
enum MdxSession {
    Ort(Session),
    #[cfg(target_os = "macos")]
    CoreMl(crate::infra::coreml::CoreMlModel),
}

impl MdxSession {
    fn run(&mut self, input: &[f32]) -> Result<Vec<f32>, String> {
        match self {
            Self::Ort(session) => run_mdx(session, input),
            #[cfg(target_os = "macos")]
            Self::CoreMl(model) => {
                let mut outputs = Vec::new();
                let shape = [1, DIM_C as i64, DIM_F as i64, DIM_T as i64];
                model.evaluate_into(&shape, input, &mut outputs)?;
                outputs.pop().ok_or_else(|| "MDX Core ML output missing".to_string())
            }
        }
    }
}

/// The Neural Engine runs the fp16 MDX model ~3x faster than the GPU and ~5x faster
/// than ORT's Core ML provider; its output stays within ~45 dB of the fp32 CPU run.
#[cfg(target_os = "macos")]
fn native_session(onnx_path: &Path, sample: &[f32]) -> Option<MdxSession> {
    let package = native_package(onnx_path.parent()?)?;
    if force_cpu() || !crate::infra::coreml::enabled() || !package_complete(&package) {
        return None;
    }
    let units = objc2_core_ml::MLComputeUnits::All;
    let mut session = crate::infra::coreml::CoreMlModel::open(&package, "input", &["output"], units)
        .map(MdxSession::CoreMl)
        .map_err(|error| log::warn!("Vocals native Core ML unavailable: {error}"))
        .ok()?;
    match session.run(sample) {
        Ok(output) if output.len() == sample.len() && output.iter().all(|v| v.is_finite()) => {
            Some(session)
        }
        Ok(_) => {
            log::warn!("Vocals native Core ML returned an invalid output, using ORT");
            None
        }
        Err(error) => {
            log::warn!("Vocals native Core ML failed, using ORT: {error}");
            None
        }
    }
}

fn run_mdx(session: &mut Session, input: &[f32]) -> Result<Vec<f32>, String> {
    let tensor = TensorRef::from_array_view(([1usize, DIM_C, DIM_F, DIM_T], input))
        .map_err(|error| format!("ORT input tensor: {error}"))?;
    let outputs = session.run(ort::inputs!["input" => tensor])
        .map_err(|error| format!("MDX inference: {error}"))?;
    let (_, data) = outputs[0].try_extract_tensor::<f32>()
        .map_err(|error| format!("MDX output extract: {error}"))?;
    Ok(data.to_vec())
}

fn select_session(onnx_path: &Path, sample: &[f32]) -> Result<(MdxSession, String), String> {
    #[cfg(target_os = "macos")]
    if let Some(session) = native_session(onnx_path, sample) {
        return Ok((session, "coreml-native".into()));
    }
    select_ort_session(onnx_path, sample).map(|(session, provider)| (MdxSession::Ort(session), provider))
}

fn select_ort_session(onnx_path: &Path, sample: &[f32]) -> Result<(Session, String), String> {
    #[cfg(windows)]
    if prefer_directml() {
        let provider = ort::ep::DirectML::default().build().error_on_failure();
        match build_session(onnx_path, Some(provider)) {
            Ok(session) => return Ok((session, "directml".into())),
            Err(error) => log::warn!("Vocals DirectML unavailable: {error}"),
        }
    }

    let mut cpu = build_session(onnx_path, None)?;
    #[cfg(target_os = "macos")]
    if let Some(provider) = (!force_cpu()).then(|| crate::infra::ort_runtime::macos_coreml(onnx_path)).flatten() {
        let probe = || -> Result<Option<Session>, String> {
            let mut accelerated = build_session(onnx_path, Some(provider))?;
            run_mdx(&mut accelerated, sample)?;
            let started = std::time::Instant::now();
            let actual = run_mdx(&mut accelerated, sample)?;
            let accelerated_time = started.elapsed();
            let started = std::time::Instant::now();
            let expected = run_mdx(&mut cpu, sample)?;
            let cpu_time = started.elapsed();
            log::info!("Vocals probe: Core ML={accelerated_time:?}, CPU={cpu_time:?}");
            let consistent = actual.len() == expected.len() && actual.iter().zip(expected).all(|(a, b)| {
                a.is_finite() && b.is_finite() && (a - b).abs() <= 0.01 + b.abs() * 0.05
            });
            Ok((consistent && accelerated_time < cpu_time).then_some(accelerated))
        };
        match probe() {
            Ok(Some(session)) => return Ok((session, "coreml".into())),
            Ok(None) => {}
            Err(error) => log::warn!("Vocals Core ML unavailable: {error}"),
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = sample;
    Ok((cpu, "cpu".into()))
}

fn check_cancelled(cancelled: Option<&AtomicBool>) -> Result<(), String> {
    if cancelled.is_some_and(|flag| flag.load(Ordering::Acquire)) {
        return Err(TranscriptionError::Cancelled.to_string());
    }
    Ok(())
}

fn get_or_create_session(
    onnx_path: &Path,
    sample: &[f32],
) -> Result<(std::sync::MutexGuard<'static, Option<CachedSession>>, String, bool), String> {
    let mut cache = loop {
        match SESSION_CACHE.try_lock() {
            Ok(guard) => break guard,
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(std::sync::TryLockError::Poisoned(_)) => {
                return Err("Session cache lock poisoned".to_string());
            }
        }
    };
    let needs_rebuild = match cache.as_ref() {
        Some(cached) => cached.onnx_path != onnx_path,
        None => true,
    };
    if needs_rebuild {
        let (session, provider) = select_session(onnx_path, sample)?;
        log::info!("Vocals isolation runtime: {provider}");
        *cache = Some(CachedSession {
            onnx_path: onnx_path.to_path_buf(),
            session,
            provider: provider.clone(),
        });
        return Ok((cache, provider, true));
    }
    let provider = cache
        .as_ref()
        .map(|c| c.provider.clone())
        .unwrap_or_else(|| "cpu".into());
    Ok((cache, provider, false))
}

/// Isolate vocals using an explicit model directory (smoke / tests).
pub fn isolate_vocals_with_model(
    model_path: &Path,
    input_wav: &Path,
    output_wav: &Path,
    on_progress: Option<&mut dyn FnMut(f64) -> Result<(), String>>,
    cancelled: Option<&AtomicBool>,
) -> Result<String, String> {
    if !installed(model_path) {
        return Err(format!(
            "Vocals isolation model is not installed at {}",
            model_path.display()
        ));
    }
    isolate_vocals_at_model(
        model_path,
        input_wav,
        output_wav,
        on_progress,
        cancelled,
    )
}

/// Isolate vocals from `input_wav` into `output_wav` (16 kHz mono PCM for ASR).
pub fn isolate_vocals_to_wav(
    app: &AppHandle,
    input_wav: &Path,
    output_wav: &Path,
    on_progress: Option<&mut dyn FnMut(f64) -> Result<(), String>>,
    cancelled: Option<&AtomicBool>,
) -> Result<String, String> {
    let model_path = model_dir(app)?;
    if !installed(&model_path) {
        return Err(
            "Vocals isolation model is not installed. Download it in transcription settings."
                .into(),
        );
    }
    // Installs that predate the Core ML package fetch it in the background; this
    // job runs on ONNX Runtime and later ones pick the package up.
    #[cfg(target_os = "macos")]
    if crate::infra::coreml::enabled()
        && !force_cpu()
        && native_package(&model_path).is_some_and(|package| !package_complete(&package))
        && !NATIVE_PACKAGE_FETCH.swap(true, Ordering::AcqRel)
    {
        let (app, model_path) = (app.clone(), model_path.clone());
        std::thread::spawn(move || {
            download_native_package(&app, &model_path);
            NATIVE_PACKAGE_FETCH.store(false, Ordering::Release);
        });
    }
    isolate_vocals_at_model(
        &model_path,
        input_wav,
        output_wav,
        on_progress,
        cancelled,
    )
}

fn isolate_vocals_at_model(
    model_path: &Path,
    input_wav: &Path,
    output_wav: &Path,
    mut on_progress: Option<&mut dyn FnMut(f64) -> Result<(), String>>,
    cancelled: Option<&AtomicBool>,
) -> Result<String, String> {
    let onnx_path = model_path.join(ONNX_FILE);

    ensure_ort_loaded()?;

    check_cancelled(cancelled)?;

    let (interleaved, sample_rate, channels) = read_wav_f32(input_wav)?;
    if channels == 0 {
        return Err("WAV has no channels".to_string());
    }
    let (left, right) = interleaved_to_planar_stereo(&interleaved, channels);
    let left = resample_linear(&left, sample_rate, SAMPLE_RATE);
    let right = resample_linear(&right, sample_rate, SAMPLE_RATE);
    let total_len = left.len().min(right.len());
    let left = &left[..total_len];
    let right = &right[..total_len];

    let peak = left
        .iter()
        .chain(right.iter())
        .map(|s| s.abs())
        .fold(0.0f32, f32::max)
        .max(1e-8);
    let left_n: Vec<f32> = left.iter().map(|s| s / peak).collect();
    let right_n: Vec<f32> = right.iter().map(|s| s / peak).collect();

    let n_sample = total_len;
    let pad = GEN_SIZE - (n_sample % GEN_SIZE);
    let mut mix_l = vec![0.0f32; TRIM + n_sample + pad + TRIM];
    let mut mix_r = vec![0.0f32; TRIM + n_sample + pad + TRIM];
    mix_l[TRIM..TRIM + n_sample].copy_from_slice(&left_n);
    mix_r[TRIM..TRIM + n_sample].copy_from_slice(&right_n);

    let mut out_l = vec![0.0f32; n_sample + pad];
    let mut out_r = vec![0.0f32; n_sample + pad];

    let chunk_count = ((n_sample + pad) / GEN_SIZE).max(1);
    let starts: Vec<usize> = (0..n_sample + pad)
        .step_by(GEN_SIZE)
        .take_while(|&i| i + CHUNK_SIZE <= mix_l.len())
        .collect();
    let mut active_provider = "cpu".to_owned();
    let mut infer_time = Duration::ZERO;

    // Chunks are independent: STFT of the next chunk and iSTFT of the previous
    // one run on helper threads while the accelerator works on the current one.
    // Output is identical to the sequential loop.
    let (stft_time, istft_time) = std::thread::scope(|scope| -> Result<_, String> {
        let (spec_tx, spec_rx) = std::sync::mpsc::sync_channel::<(usize, Vec<f32>)>(2);
        let (pred_tx, pred_rx) = std::sync::mpsc::sync_channel::<(usize, Vec<f32>)>(2);
        let (mix_l, mix_r, starts) = (&mix_l, &mix_r, &starts);

        let producer = scope.spawn(move || -> Result<Duration, String> {
            let mut planner = RealFftPlanner::<f32>::new();
            let mut elapsed = Duration::ZERO;
            for &i in starts {
                check_cancelled(cancelled)?;
                let started = std::time::Instant::now();
                let end = i + CHUNK_SIZE;
                let mut left_spec = vec![0.0f32; DIM_F * DIM_T * 2];
                let mut right_spec = vec![0.0f32; DIM_F * DIM_T * 2];
                stft_channel(&mix_l[i..end], &mut planner, &mut left_spec)?;
                stft_channel(&mix_r[i..end], &mut planner, &mut right_spec)?;
                let spek = pack_stereo_spectrogram(&left_spec, &right_spec);
                elapsed += started.elapsed();
                if spec_tx.send((i, spek)).is_err() {
                    break;
                }
            }
            Ok(elapsed)
        });

        let (out_l, out_r) = (&mut out_l, &mut out_r);
        let consumer = scope.spawn(move || -> Result<Duration, String> {
            let mut planner = RealFftPlanner::<f32>::new();
            let mut elapsed = Duration::ZERO;
            for (dst, data) in pred_rx {
                let started = std::time::Instant::now();
                let (wav_l, wav_r) = unpack_and_istft(&data, &mut planner)?;
                // Drop STFT edge trim; keep GEN_SIZE samples.
                if dst + GEN_SIZE <= out_l.len() {
                    out_l[dst..dst + GEN_SIZE].copy_from_slice(&wav_l[TRIM..TRIM + GEN_SIZE]);
                    out_r[dst..dst + GEN_SIZE].copy_from_slice(&wav_r[TRIM..TRIM + GEN_SIZE]);
                }
                elapsed += started.elapsed();
            }
            Ok(elapsed)
        });

        let inference = (|| -> Result<(), String> {
            let mut cache = None;
            for (chunk_index, (i, spek)) in spec_rx.iter().enumerate() {
                check_cancelled(cancelled)?;
                if cache.is_none() {
                    let (loaded, provider, _) = get_or_create_session(&onnx_path, &spek)?;
                    cache = Some(loaded);
                    active_provider = provider;
                }
                let cached = cache
                    .as_mut()
                    .and_then(|guard| guard.as_mut())
                    .ok_or_else(|| "ORT session is missing".to_string())?;
                let started = std::time::Instant::now();
                let data = match cached.session.run(&spek) {
                    Ok(data) => data,
                    // A Core ML failure mid-job falls back to ORT instead of failing the job.
                    #[cfg(target_os = "macos")]
                    Err(error) if matches!(cached.session, MdxSession::CoreMl(_)) => {
                        log::warn!("Vocals native Core ML failed, switching to ORT: {error}");
                        let (session, provider) = select_ort_session(&cached.onnx_path, &spek)?;
                        cached.session = MdxSession::Ort(session);
                        cached.provider = provider.clone();
                        active_provider = provider;
                        cached.session.run(&spek)?
                    }
                    Err(error) => return Err(error),
                };
                infer_time += started.elapsed();
                if pred_tx.send((i, data)).is_err() {
                    break;
                }
                if let Some(callback) = on_progress.as_deref_mut() {
                    let chunk_ratio = (chunk_index + 1) as f64 / chunk_count as f64;
                    // Reserve the final percent for post-processing (resample + WAV write).
                    let display_ratio = (chunk_ratio * 0.99).min(0.99);
                    callback(display_ratio)?;
                }
            }
            // Dropping the guard releases the session cache lock before
            // post-processing so other jobs cannot deadlock on the same mutex.
            Ok(())
        })();
        // Closing both channels stops the helpers early on error or cancel.
        drop(spec_rx);
        drop(pred_tx);
        let join = |result: std::thread::Result<Result<Duration, String>>| {
            result.unwrap_or_else(|_| Err("Vocals worker thread panicked".to_string()))
        };
        let (stft, istft) = (join(producer.join()), join(consumer.join()));
        inference?;
        Ok((stft?, istft?))
    })?;
    log::info!(
        "Vocals isolation: {} chunks, STFT={stft_time:?} inference={infer_time:?} iSTFT={istft_time:?} ({active_provider})",
        starts.len()
    );

    out_l.truncate(n_sample);
    out_r.truncate(n_sample);
    for sample in out_l.iter_mut().chain(out_r.iter_mut()) {
        *sample *= peak;
    }

    check_cancelled(cancelled)?;

    let mono = stereo_to_mono(&out_l, &out_r);
    let mono_16k = resample_linear(&mono, SAMPLE_RATE, ASR_SAMPLE_RATE);

    check_cancelled(cancelled)?;

    if let Some(parent) = output_wav.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create output directory: {error}"))?;
    }

    if let Some(callback) = on_progress.as_deref_mut() {
        callback(0.995)?;
    }

    write_wav_f32_mono(output_wav, &mono_16k, ASR_SAMPLE_RATE)?;

    if let Some(callback) = on_progress.as_deref_mut() {
        callback(1.0)?;
    }

    Ok(active_provider)
}

/// Path for vocals WAV next to the clip mix WAV.
pub fn vocals_output_path(input_wav: &Path) -> PathBuf {
    input_wav
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("transcribe-audio-vocals.wav")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunk_geometry_matches_uvr() {
        assert_eq!(CHUNK_SIZE, 261_120);
        assert_eq!(TRIM, 3_840);
        assert_eq!(GEN_SIZE, 253_440);
        assert_eq!(N_BINS, 3_841);
    }

    #[test]
    fn resample_preserves_silence_length_ratio() {
        let input = vec![0.0f32; 44_100];
        let out = resample_linear(&input, 44_100, 16_000);
        assert!((out.len() as i32 - 16_000).abs() <= 1);
    }

    #[test]
    fn reflect_pad_symmetric() {
        let input = vec![1.0f32, 2.0, 3.0, 4.0];
        let padded = reflect_pad(&input, 2);
        assert_eq!(padded, vec![3.0, 2.0, 1.0, 2.0, 3.0, 4.0, 3.0, 2.0]);
    }

    #[test]
    fn gen_size_covers_full_track() {
        let total_len = 500_000usize;
        let pad = GEN_SIZE - (total_len % GEN_SIZE);
        let mut covered = 0usize;
        let mut i = 0usize;
        while i < total_len + pad {
            covered += GEN_SIZE;
            i += GEN_SIZE;
        }
        assert!(covered >= total_len);
    }
}
