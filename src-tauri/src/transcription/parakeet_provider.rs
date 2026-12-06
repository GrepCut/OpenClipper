use super::parakeet_tokens::{
    extract_timestamped_tokens, group_words_into_segments, merge_sentencepiece_tokens,
};
use super::types::{
    ParakeetTranscriptionProgress, ParakeetTranscriptionResult, TranscriptionError,
};
use super::wav_pcm::WavPcmSource;
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineTransducerModelConfig};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

// The Parakeet encoder uses quadratic self-attention. Supplying a full video
// soundtrack can exceed its usable attention window and makes ONNX Runtime
// abort the process rather than returning an inference error. Keep every call
// well below that limit and stitch the timestamped results afterwards.
pub const MAX_DECODE_CHUNK_SECONDS: usize = 30;

pub struct ParakeetProvider {
    recognizer: OfflineRecognizer,
    provider_name: String,
}

impl ParakeetProvider {
    pub fn load(model_dir: impl AsRef<Path>, num_threads: i32) -> Result<Self, TranscriptionError> {
        Self::load_with_provider(model_dir, "cpu", num_threads)
    }

    pub fn load_with_provider(
        model_dir: impl AsRef<Path>,
        provider: &str,
        num_threads: i32,
    ) -> Result<Self, TranscriptionError> {
        let model_dir = model_dir.as_ref();
        let mut config = OfflineRecognizerConfig::default();

        config.model_config.transducer = OfflineTransducerModelConfig {
            encoder: Some(required_model_path(model_dir, "encoder.int8.onnx")?),
            decoder: Some(required_model_path(model_dir, "decoder.int8.onnx")?),
            joiner: Some(required_model_path(model_dir, "joiner.int8.onnx")?),
        };
        config.model_config.tokens = Some(required_model_path(model_dir, "tokens.txt")?);
        config.model_config.model_type = Some("nemo_transducer".into());
        config.model_config.provider = Some(provider.to_string());
        config.model_config.num_threads = num_threads;
        config.model_config.debug = false;

        let recognizer = OfflineRecognizer::create(&config).ok_or_else(|| {
            TranscriptionError::ModelLoad(format!(
                "Failed to create OfflineRecognizer (provider={provider})"
            ))
        })?;

        Ok(Self {
            recognizer,
            provider_name: provider.to_string(),
        })
    }

    pub fn smoke_decode(&self, sample_rate: i32, samples: &[f32]) -> bool {
        self.probe_text(sample_rate, samples).is_some()
    }

    pub fn probe_text(&self, sample_rate: i32, samples: &[f32]) -> Option<String> {
        let stream = self.recognizer.create_stream();
        stream.accept_waveform(sample_rate, samples);
        self.recognizer.decode(&stream);
        stream.get_result().map(|result| result.text)
    }

    pub fn transcribe_wav(
        &self,
        audio_path: impl AsRef<Path>,
    ) -> Result<ParakeetTranscriptionResult, TranscriptionError> {
        self.transcribe_wav_with_progress::<fn(ParakeetTranscriptionProgress) -> Result<(), String>>(
            audio_path,
            None,
            None,
        )
    }

    pub fn transcribe_wav_with_progress<F>(
        &self,
        audio_path: impl AsRef<Path>,
        cancelled: Option<&AtomicBool>,
        mut on_progress: Option<&mut F>,
    ) -> Result<ParakeetTranscriptionResult, TranscriptionError>
    where
        F: FnMut(ParakeetTranscriptionProgress) -> Result<(), String>,
    {
        let started = Instant::now();
        let mut wave = WavPcmSource::open(audio_path.as_ref())?;
        let sample_rate = wave.sample_rate();
        let duration_ms = wave.duration_ms();
        let chunk_samples = (sample_rate as usize).saturating_mul(MAX_DECODE_CHUNK_SECONDS);

        let chunk_count = wave.chunk_count(MAX_DECODE_CHUNK_SECONDS).max(1);
        let mut text_parts = Vec::new();
        let mut words = Vec::new();
        let mut chunk_index = 0usize;
        loop {
            if cancelled.is_some_and(|flag| flag.load(Ordering::Acquire)) {
                return Err(TranscriptionError::Cancelled);
            }

            let Some(samples) = wave.next_mono_chunk(chunk_samples)? else {
                break;
            };

            let stream = self.recognizer.create_stream();
            stream.accept_waveform(sample_rate, &samples);
            self.recognizer.decode(&stream);

            let result = stream
                .get_result()
                .ok_or_else(|| TranscriptionError::Inference("Model returned no result".into()))?;

            if !result.text.trim().is_empty() {
                text_parts.push(result.text.clone());
            }

            let offset_seconds = chunk_index * MAX_DECODE_CHUNK_SECONDS;
            let offset_seconds = offset_seconds as f64;
            words.extend(
                merge_sentencepiece_tokens(&extract_timestamped_tokens(&result))
                    .into_iter()
                    .map(|mut word| {
                        word.start_time += offset_seconds;
                        word.end_time += offset_seconds;
                        word
                    }),
            );

            if let Some(callback) = on_progress.as_deref_mut() {
                let completed = chunk_index + 1;
                callback(ParakeetTranscriptionProgress {
                    phase: "inferencing".into(),
                    chunk_index,
                    chunk_count,
                    ratio: completed as f64 / chunk_count as f64,
                    provider: Some(self.provider_name.clone()),
                })
                .map_err(TranscriptionError::Inference)?;
            }
            chunk_index += 1;
        }

        let segments = group_words_into_segments(&words);
        let text = if text_parts.is_empty() {
            words
                .iter()
                .map(|word| word.text.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            text_parts.join(" ")
        };

        let processing_time_ms = started.elapsed().as_millis() as u64;
        let audio_seconds = duration_ms as f64 / 1000.0;
        log::info!(
            "Parakeet: provider={} audio_seconds={audio_seconds:.2} chunks={chunk_count} processing_ms={processing_time_ms} real_time_factor={:.3}",
            self.provider_name,
            processing_time_ms as f64 / duration_ms.max(1) as f64,
        );

        Ok(ParakeetTranscriptionResult {
            text,
            duration_ms,
            processing_time_ms,
            engine: "parakeet_local".to_string(),
            provider: self.provider_name.clone(),
            words,
            segments,
        })
    }
}

fn required_model_path(directory: &Path, filename: &str) -> Result<String, TranscriptionError> {
    let path: PathBuf = directory.join(filename);
    if !path.exists() {
        return Err(TranscriptionError::ModelNotInstalled);
    }
    path.to_str().map(str::to_owned).ok_or_else(|| {
        TranscriptionError::ModelLoad(format!("Invalid path: {}", path.display()))
    })
}
