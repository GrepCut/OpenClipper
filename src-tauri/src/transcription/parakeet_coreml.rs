//! Parakeet TDT 0.6B v3 on native Core ML (Neural Engine), macOS only.
//!
//! sherpa-onnx cannot accelerate Parakeet on a Mac: it registers ONNX Runtime's
//! Core ML provider in NeuralNetwork format, and the int8 encoder splits into ~300
//! partitions that run slower than the CPU. The FluidInference ML Programs
//! (scripts/models/fetch-coreml-asr.py) transcribe several times faster than
//! int8 sherpa on the CPU with the same accuracy.
//!
//! The export has a fixed 15 s window. A window that starts mid-sentence may decode
//! blanks until the next sentence, so windows overlap by half: every stretch of
//! audio is owned by a window that started 7.5 s earlier, and the newer window
//! only fills gaps there.

use super::parakeet_tokens::{group_words_into_segments, merge_sentencepiece_tokens, TimestampedToken};
use super::types::{
    ParakeetTranscriptionProgress, ParakeetTranscriptionResult, TranscriptionError,
    TranscriptionWord,
};
use super::wav_pcm::WavPcmSource;
use crate::infra::coreml::{CoreMlModel, Tensor};
use objc2_core_ml::MLComputeUnits;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

pub const PROVIDER: &str = "coreml";
/// `vocab.json` is fetched last, so it marks a fully downloaded package.
pub const MARKER_FILE: &str = "vocab.json";
const PACKAGES: [&str; 4] = [
    "Preprocessor.mlmodelc",
    "Encoder.mlmodelc",
    "Decoder.mlmodelc",
    "JointDecision.mlmodelc",
];

const SAMPLE_RATE: i32 = 16_000;
const SAMPLES_PER_FRAME: usize = 1_280; // 80 ms encoder frame
const WINDOW_SAMPLES: usize = 240_000; // 15 s, fixed by the export
const WINDOW_FRAMES: usize = 188;
const HOP_FRAMES: usize = WINDOW_FRAMES / 2;
/// The last second of a window has little right context: the next window takes
/// over a second before the previous one ends.
const HANDOVER_MARGIN_FRAMES: usize = 12;
const ENCODER_DIM: usize = 1_024;
const DECODER_STATE: usize = 2 * 640;
const MAX_SYMBOLS_PER_FRAME: usize = 10;
const FRAME_SECONDS: f64 = SAMPLES_PER_FRAME as f64 / SAMPLE_RATE as f64;
/// Same word heard by two windows: start times this close (seconds).
const SAME_WORD_SECONDS: f64 = 0.75;

/// `models/macos/<model>/` next to `models/<model>/`, as on the CDN.
pub fn package_dir(model_dir: &Path) -> Option<PathBuf> {
    Some(model_dir.parent()?.join("macos").join(model_dir.file_name()?))
}

pub fn package_complete(dir: &Path) -> bool {
    dir.join(MARKER_FILE).is_file() && PACKAGES.iter().all(|package| dir.join(package).is_dir())
}

pub struct ParakeetCoreMl {
    preprocessor: CoreMlModel,
    encoder: CoreMlModel,
    decoder: CoreMlModel,
    joint: CoreMlModel,
    vocab: Vec<String>,
    blank: i32,
}

struct DecoderState {
    output: Vec<f32>,
    h: Vec<f32>,
    c: Vec<f32>,
}

impl ParakeetCoreMl {
    pub fn open(dir: &Path) -> Result<Self, String> {
        let open = |name: &str, units| CoreMlModel::open_compiled(&dir.join(name), units);
        let vocab: std::collections::HashMap<usize, String> = serde_json::from_slice(
            &std::fs::read(dir.join(MARKER_FILE)).map_err(|error| format!("{MARKER_FILE}: {error}"))?,
        )
        .map_err(|error| format!("{MARKER_FILE}: {error}"))?;
        let vocab: Vec<String> = (0..vocab.len())
            .map(|id| vocab.get(&id).cloned().ok_or(format!("{MARKER_FILE} lacks id {id}")))
            .collect::<Result<_, _>>()?;
        Ok(Self {
            preprocessor: open(PACKAGES[0], MLComputeUnits::All)?,
            encoder: open(PACKAGES[1], MLComputeUnits::All)?,
            // One step at a time: dispatching to the Neural Engine costs more than it saves.
            decoder: open(PACKAGES[2], MLComputeUnits::CPUOnly)?,
            joint: open(PACKAGES[3], MLComputeUnits::CPUOnly)?,
            blank: vocab.len() as i32,
            vocab,
        })
    }

    pub fn transcribe_wav_with_progress<F>(
        &mut self,
        audio_path: impl AsRef<Path>,
        cancelled: Option<&AtomicBool>,
        mut on_progress: Option<&mut F>,
    ) -> Result<ParakeetTranscriptionResult, TranscriptionError>
    where
        F: FnMut(ParakeetTranscriptionProgress) -> Result<(), String>,
    {
        let started = Instant::now();
        let mut wave = WavPcmSource::open(audio_path.as_ref())?;
        if wave.sample_rate() != SAMPLE_RATE {
            return Err(TranscriptionError::InvalidAudio(format!(
                "Core ML Parakeet needs {SAMPLE_RATE} Hz audio, got {}",
                wave.sample_rate()
            )));
        }
        let duration_ms = wave.duration_ms();
        let total_frames = (duration_ms as usize * SAMPLE_RATE as usize / 1000).div_ceil(SAMPLES_PER_FRAME);
        let window_count = window_count(total_frames);

        // Sliding buffer: `buffer[0]` is sample `buffer_start` of the file.
        let mut buffer: Vec<f32> = Vec::with_capacity(WINDOW_SAMPLES * 2);
        let mut buffer_start = 0usize;
        let mut words: Vec<(TranscriptionWord, usize)> = Vec::new();
        for window in 0..window_count {
            if cancelled.is_some_and(|flag| flag.load(Ordering::Acquire)) {
                return Err(TranscriptionError::Cancelled);
            }
            let start = window * HOP_FRAMES * SAMPLES_PER_FRAME;
            buffer.drain(..(start - buffer_start).min(buffer.len()));
            buffer_start = start;
            if buffer.len() < WINDOW_SAMPLES {
                if let Some(samples) = wave.next_mono_chunk(WINDOW_SAMPLES - buffer.len())? {
                    buffer.extend(samples);
                }
            }

            let tokens = self
                .decode_window(&buffer[..buffer.len().min(WINDOW_SAMPLES)], window * HOP_FRAMES)
                .map_err(TranscriptionError::Inference)?;
            merge_window_words(&mut words, merge_sentencepiece_tokens(&tokens), window);

            if let Some(callback) = on_progress.as_deref_mut() {
                callback(ParakeetTranscriptionProgress {
                    phase: "inferencing".into(),
                    chunk_index: window,
                    chunk_count: window_count,
                    ratio: (window + 1) as f64 / window_count as f64,
                    provider: Some(PROVIDER.into()),
                })
                .map_err(TranscriptionError::Inference)?;
            }
        }

        let words: Vec<TranscriptionWord> = words.into_iter().map(|(word, _)| word).collect();
        let segments = group_words_into_segments(&words);
        let text = words.iter().map(|word| word.text.as_str()).collect::<Vec<_>>().join(" ");
        let processing_time_ms = started.elapsed().as_millis() as u64;
        log::info!(
            "Parakeet: provider={PROVIDER} audio_seconds={:.2} windows={window_count} processing_ms={processing_time_ms} real_time_factor={:.3}",
            duration_ms as f64 / 1000.0,
            processing_time_ms as f64 / duration_ms.max(1) as f64,
        );
        Ok(ParakeetTranscriptionResult {
            text,
            duration_ms,
            processing_time_ms,
            engine: "parakeet_local".to_string(),
            provider: PROVIDER.to_string(),
            words,
            segments,
        })
    }

    /// Greedy TDT decoding of one window from a fresh decoder state. Tokens carry
    /// absolute times; `first_frame` is the window's first encoder frame.
    fn decode_window(&mut self, samples: &[f32], first_frame: usize) -> Result<Vec<TimestampedToken>, String> {
        let mut audio = vec![0.0f32; WINDOW_SAMPLES];
        audio[..samples.len()].copy_from_slice(samples);
        let mut out = Vec::new();
        self.preprocessor.predict(
            &[
                ("audio_signal", &[1, WINDOW_SAMPLES as i64], Tensor::F32(&audio)),
                ("audio_length", &[1], Tensor::I32(&[samples.len() as i32])),
            ],
            &["mel", "mel_length"],
            &mut out,
        )?;
        let (mel, mel_length) = (std::mem::take(&mut out[0]), out[1][0] as i32);
        self.encoder.predict(
            &[
                ("mel", &[1, 128, mel.len() as i64 / 128], Tensor::F32(&mel)),
                ("mel_length", &[1], Tensor::I32(&[mel_length])),
            ],
            &["encoder", "encoder_length"],
            &mut out,
        )?;
        let frames = (out[1][0] as usize).min(WINDOW_FRAMES);
        // [1, ENCODER_DIM, WINDOW_FRAMES] -> one contiguous vector per frame.
        let encoded = &out[0];
        let steps = encoded.len() / ENCODER_DIM;
        let frame = |t: usize| -> Vec<f32> { (0..ENCODER_DIM).map(|c| encoded[c * steps + t]).collect() };
        let frame_vectors: Vec<Vec<f32>> = (0..frames).map(frame).collect();

        let mut state = self.decoder_step(self.blank, None)?;
        let mut tokens = Vec::new();
        let (mut t, mut emitted) = (0usize, 0usize);
        let mut joint_out = Vec::new();
        while t < frames {
            self.joint.predict(
                &[
                    ("encoder_step", &[1, ENCODER_DIM as i64, 1], Tensor::F32(&frame_vectors[t])),
                    ("decoder_step", &[1, 640, 1], Tensor::F32(&state.output)),
                ],
                &["token_id", "duration"],
                &mut joint_out,
            )?;
            let (token, mut step) = (joint_out[0][0] as i32, joint_out[1][0] as usize);
            if token != self.blank {
                let text = self.vocab.get(token as usize).cloned().unwrap_or_default();
                let start = first_frame + t;
                tokens.push(TimestampedToken {
                    text,
                    start_ms: (start as f64 * FRAME_SECONDS * 1000.0) as u64,
                    end_ms: ((start + step.max(1)) as f64 * FRAME_SECONDS * 1000.0) as u64,
                });
                state = self.decoder_step(token, Some(&state))?;
                emitted += 1;
            }
            if step == 0 && (token == self.blank || emitted >= MAX_SYMBOLS_PER_FRAME) {
                step = 1;
            }
            if step > 0 {
                emitted = 0;
            }
            t += step;
        }
        Ok(tokens)
    }

    fn decoder_step(&mut self, token: i32, previous: Option<&DecoderState>) -> Result<DecoderState, String> {
        let zeros = vec![0.0f32; DECODER_STATE];
        let (h, c) = previous.map_or((&zeros, &zeros), |state| (&state.h, &state.c));
        let mut out = Vec::new();
        self.decoder.predict(
            &[
                ("targets", &[1, 1], Tensor::I32(&[token])),
                ("target_length", &[1], Tensor::I32(&[1])),
                ("h_in", &[2, 1, 640], Tensor::F32(h)),
                ("c_in", &[2, 1, 640], Tensor::F32(c)),
            ],
            &["decoder", "h_out", "c_out"],
            &mut out,
        )?;
        let mut out = out.into_iter();
        Ok(DecoderState {
            output: out.next().unwrap_or_default(),
            h: out.next().unwrap_or_default(),
            c: out.next().unwrap_or_default(),
        })
    }
}

fn window_count(total_frames: usize) -> usize {
    total_frames.saturating_sub(WINDOW_FRAMES).div_ceil(HOP_FRAMES) + 1
}

fn normalized(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

fn midpoint(word: &TranscriptionWord) -> f64 {
    (word.start_time + word.end_time) / 2.0
}

/// Window `index` owns words from a second before the previous window ends. There
/// its words replace what earlier windows heard at the same time (their last word
/// is cut by the window edge); before that, it only fills gaps.
fn merge_window_words(
    accumulated: &mut Vec<(TranscriptionWord, usize)>,
    words: Vec<TranscriptionWord>,
    index: usize,
) {
    if index == 0 {
        accumulated.extend(words.into_iter().map(|word| (word, index)));
        return;
    }
    let owner = ((index * HOP_FRAMES + WINDOW_FRAMES - HOP_FRAMES - HANDOVER_MARGIN_FRAMES) as f64)
        * FRAME_SECONDS;
    for word in words {
        if midpoint(&word) >= owner {
            accumulated.retain(|(previous, window)| {
                *window == index
                    || midpoint(previous) < owner - 1.0
                    || previous.end_time <= word.start_time
                    || word.end_time <= previous.start_time
            });
            accumulated.push((word, index));
            continue;
        }
        let text = normalized(&word.text);
        let heard = accumulated.iter().rev().take(96).any(|(previous, _)| {
            (!text.is_empty()
                && normalized(&previous.text) == text
                && (previous.start_time - word.start_time).abs() <= SAME_WORD_SECONDS)
                || (previous.start_time <= word.start_time && word.start_time <= previous.end_time)
        });
        if !heard {
            accumulated.push((word, index));
        }
    }
    accumulated.sort_by(|left, right| left.0.start_time.total_cmp(&right.0.start_time));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, start: f64, end: f64) -> TranscriptionWord {
        TranscriptionWord { text: text.into(), start_time: start, end_time: end }
    }

    #[test]
    fn windows_cover_the_audio_with_half_overlap() {
        assert_eq!(window_count(0), 1);
        assert_eq!(window_count(WINDOW_FRAMES), 1);
        assert_eq!(window_count(WINDOW_FRAMES + 1), 2);
        assert_eq!(window_count(WINDOW_FRAMES + HOP_FRAMES), 2);
        assert_eq!(window_count(WINDOW_FRAMES + HOP_FRAMES + 1), 3);
    }

    #[test]
    fn owned_words_replace_the_previous_windows_cut_word() {
        // Window 1 starts at 7.52 s and owns words from 13.92 s.
        let mut words = vec![(word("wy", 14.0, 14.2), 0), (word("Walczyłem", 1.0, 1.5), 0)];
        words.sort_by(|a, b| a.0.start_time.total_cmp(&b.0.start_time));
        merge_window_words(&mut words, vec![word("wyborem.", 14.0, 14.6)], 1);
        let texts: Vec<&str> = words.iter().map(|(w, _)| w.text.as_str()).collect();
        assert_eq!(texts, ["Walczyłem", "wyborem."]);
    }

    #[test]
    fn overlap_only_fills_gaps() {
        let mut words = vec![(word("so", 9.0, 9.2), 0)];
        merge_window_words(
            &mut words,
            vec![word("so", 9.1, 9.3), word("far", 10.0, 10.2)],
            1,
        );
        let texts: Vec<&str> = words.iter().map(|(w, _)| w.text.as_str()).collect();
        assert_eq!(texts, ["so", "far"]);
    }
}
