use super::parakeet_provider::ParakeetProvider;
use super::types::{ParakeetTranscriptionProgress, ParakeetTranscriptionResult, TranscriptionError};
use std::path::Path;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

/// sherpa-onnx's Core ML provider is not offered on macOS: it runs Parakeet slower
/// than the CPU. The Mac accelerates with the native package instead.
fn accelerated_provider() -> Option<&'static str> {
    cfg!(windows).then_some("directml")
}

pub fn default_thread_count() -> i32 {
    std::thread::available_parallelism()
        .map(|count| count.get().min(8) as i32)
        .unwrap_or(2)
}

pub enum ParakeetEngine {
    Sherpa(ParakeetProvider),
    #[cfg(target_os = "macos")]
    CoreMl {
        engine: super::parakeet_coreml::ParakeetCoreMl,
        model_dir: PathBuf,
        num_threads: i32,
    },
}

impl ParakeetEngine {
    pub fn transcribe_wav(
        &mut self,
        audio_path: impl AsRef<Path>,
    ) -> Result<ParakeetTranscriptionResult, TranscriptionError> {
        self.transcribe_wav_with_progress::<fn(ParakeetTranscriptionProgress) -> Result<(), String>>(
            audio_path, None, None,
        )
    }

    pub fn transcribe_wav_with_progress<F>(
        &mut self,
        audio_path: impl AsRef<Path>,
        cancelled: Option<&AtomicBool>,
        on_progress: Option<&mut F>,
    ) -> Result<ParakeetTranscriptionResult, TranscriptionError>
    where
        F: FnMut(ParakeetTranscriptionProgress) -> Result<(), String>,
    {
        match self {
            Self::Sherpa(provider) => {
                provider.transcribe_wav_with_progress(audio_path, cancelled, on_progress)
            }
            #[cfg(target_os = "macos")]
            Self::CoreMl { engine, model_dir, num_threads } => {
                let mut on_progress = on_progress;
                match engine.transcribe_wav_with_progress(
                    audio_path.as_ref(),
                    cancelled,
                    on_progress.as_deref_mut(),
                ) {
                    Err(error) if !matches!(error, TranscriptionError::Cancelled) => {
                        log::warn!("Parakeet Core ML failed, using CPU: {error}");
                        *self = Self::Sherpa(ParakeetProvider::load_with_provider(
                            &*model_dir,
                            "cpu",
                            *num_threads,
                        )?);
                        self.transcribe_wav_with_progress(audio_path, cancelled, on_progress)
                    }
                    result => result,
                }
            }
        }
    }
}

/// The native Core ML package, when downloaded and Core ML is not opted out.
#[cfg(target_os = "macos")]
fn native_package(model_dir: &Path) -> Option<PathBuf> {
    super::parakeet_coreml::package_dir(model_dir)
        .filter(|dir| crate::infra::coreml::enabled() && super::parakeet_coreml::package_complete(dir))
}

pub fn load_preferred(
    model_dir: &Path,
    num_threads: i32,
) -> Result<(ParakeetEngine, String), TranscriptionError> {
    #[cfg(target_os = "macos")]
    if let Some(package) = native_package(model_dir) {
        match super::parakeet_coreml::ParakeetCoreMl::open(&package) {
            Ok(engine) => {
                let engine = ParakeetEngine::CoreMl {
                    engine,
                    model_dir: model_dir.to_path_buf(),
                    num_threads,
                };
                return Ok((engine, super::parakeet_coreml::PROVIDER.to_owned()));
            }
            Err(error) => log::warn!("Parakeet Core ML unavailable, using CPU: {error}"),
        }
    }
    if let Some(name) = accelerated_provider() {
        match ParakeetProvider::load_with_provider(model_dir, name, num_threads) {
            Ok(accelerated) => return Ok((ParakeetEngine::Sherpa(accelerated), name.to_owned())),
            Err(error) => log::warn!("Parakeet {name} load failed: {error}"),
        }
    }
    let cpu = ParakeetProvider::load_with_provider(model_dir, "cpu", num_threads)?;
    Ok((ParakeetEngine::Sherpa(cpu), "cpu".to_owned()))
}

/// Probe installed models without changing the provider selected for transcription.
pub fn select_provider(model_dir: &Path, num_threads: i32) -> (String, bool) {
    #[cfg(target_os = "macos")]
    if native_package(model_dir).is_some() {
        // Loading falls back to the CPU if Core ML rejects the package.
        return (super::parakeet_coreml::PROVIDER.to_owned(), true);
    }
    if let Some(name) = accelerated_provider() {
        if smoke_provider(model_dir, name, num_threads) {
            return (name.to_owned(), true);
        }
    }
    ("cpu".to_owned(), false)
}

pub fn smoke_provider(model_dir: &Path, provider: &str, num_threads: i32) -> bool {
    let parakeet = match ParakeetProvider::load_with_provider(model_dir, provider, num_threads) {
        Ok(provider) => provider,
        Err(error) => {
            log::debug!("Parakeet {provider} load failed: {error}");
            return false;
        }
    };
    parakeet.smoke_decode(16_000, &vec![0.0f32; 16_000])
}
