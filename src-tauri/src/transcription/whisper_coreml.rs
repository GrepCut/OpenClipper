//! Whisper large-v3-turbo on native Core ML (WhisperKit export), macOS only.
//!
//! sherpa-onnx's Core ML provider runs Whisper's int8 encoder ~30x slower than
//! the CPU, so the Mac decodes with WhisperKit's ML Programs
//! (scripts/models/fetch-coreml-asr.py): MelSpectrogram -> AudioEncoder ->
//! TextDecoder with an explicit KV cache. Each chunk yields the same
//! `OfflineRecognizerResult` sherpa does (tokens, DTW start times and durations,
//! language), so whisper_genai's merging and clean-up apply unchanged.

use crate::infra::coreml::{f32_to_f16, CoreMlArray, CoreMlModel};
use base64::Engine as _;
use objc2_core_ml::{MLComputeUnits, MLMultiArrayDataType};
use sherpa_onnx::OfflineRecognizerResult;
use std::path::{Path, PathBuf};

/// `generation_config.json` is fetched last, so it marks a fully downloaded package.
pub const MARKER_FILE: &str = "generation_config.json";
const PACKAGES: [&str; 3] = ["MelSpectrogram.mlmodelc", "AudioEncoder.mlmodelc", "TextDecoder.mlmodelc"];

const SAMPLES: usize = 480_000; // 30 s at 16 kHz
const SAMPLES_PER_FRAME: usize = 320; // encoder frames: 20 ms
const ENCODER_FRAMES: usize = 1_500;
const CONTEXT: usize = 448;
const CACHE_WIDTH: usize = 4 * 1_280; // decoder layers x d_model
const MAX_TOKENS: usize = 224;
const MASKED: f32 = -10_000.0;
const MEDIAN_WIDTH: usize = 7;

const EOT: usize = 50_257;
const SOT: i32 = 50_258;
const FIRST_LANGUAGE: usize = 50_259;
const TRANSCRIBE: i32 = 50_360;
const NO_TIMESTAMPS: i32 = 50_364;
/// Never the first token: a bare space or an empty transcript.
const BEGIN_SUPPRESS: [usize; 2] = [220, EOT];
/// Whisper's language tokens, in token order (large-v3 adds `yue`).
const LANGUAGES: [&str; 100] = [
    "en", "zh", "de", "es", "ru", "ko", "fr", "ja", "pt", "tr", "pl", "ca", "nl", "ar", "sv", "it",
    "id", "hi", "fi", "vi", "he", "uk", "el", "ms", "cs", "ro", "da", "hu", "ta", "no", "th", "ur",
    "hr", "bg", "lt", "la", "mi", "ml", "cy", "sk", "te", "fa", "lv", "bn", "sr", "az", "sl", "kn",
    "et", "mk", "br", "eu", "is", "hy", "ne", "mn", "bs", "kk", "sq", "sw", "gl", "mr", "pa", "si",
    "km", "sn", "yo", "so", "af", "oc", "ka", "be", "tg", "sd", "gu", "am", "yi", "lo", "uz", "fo",
    "ht", "ps", "tk", "nn", "mt", "sa", "lb", "my", "bo", "tl", "mg", "as", "tt", "haw", "ln", "ha",
    "ba", "jw", "su", "yue",
];

/// `models/macos/<model>/` next to `models/<model>/`, as on the CDN.
pub fn package_dir(model_dir: &Path) -> Option<PathBuf> {
    Some(model_dir.parent()?.join("macos").join(model_dir.file_name()?))
}

pub fn package_complete(dir: &Path) -> bool {
    dir.join(MARKER_FILE).is_file() && PACKAGES.iter().all(|package| dir.join(package).is_dir())
}

pub struct WhisperCoreMl {
    mel: CoreMlModel,
    encoder: CoreMlModel,
    decoder: CoreMlModel,
    /// Token id -> UTF-8 bytes (a token may hold part of a character).
    vocab: Vec<Vec<u8>>,
    cache: DecoderCache,
}

struct DecoderCache {
    key: CoreMlArray,
    value: CoreMlArray,
    update_mask: CoreMlArray,
    padding_mask: CoreMlArray,
    input_id: CoreMlArray,
    position: CoreMlArray,
    length: usize,
    updates: Vec<f32>,
}

impl DecoderCache {
    fn new() -> Result<Self, String> {
        let half = |shape: &[i64]| CoreMlArray::zeros(shape, MLMultiArrayDataType::Float16);
        let int = || CoreMlArray::zeros(&[1], MLMultiArrayDataType::Int32);
        let cache_shape = [1, CACHE_WIDTH as i64, 1, CONTEXT as i64];
        Ok(Self {
            key: half(&cache_shape)?,
            value: half(&cache_shape)?,
            update_mask: half(&[1, CONTEXT as i64])?,
            padding_mask: half(&[1, CONTEXT as i64])?,
            input_id: int()?,
            position: int()?,
            length: 0,
            updates: Vec::new(),
        })
    }

    fn reset(&mut self) {
        self.key.f16_mut().fill(0);
        self.value.f16_mut().fill(0);
        self.update_mask.f16_mut().fill(0);
        self.padding_mask.f16_mut().fill(f32_to_f16(MASKED));
        self.length = 0;
    }
}

/// One decoder step's outputs.
struct Step {
    logits: Vec<f32>,
    /// Cross-attention of the alignment heads over the 1500 encoder frames.
    alignment: Vec<f32>,
}

impl WhisperCoreMl {
    pub fn open(package: &Path, tokens: &Path) -> Result<Self, String> {
        let open = |name: &str| CoreMlModel::open_compiled(&package.join(name), MLComputeUnits::All);
        Ok(Self {
            mel: open(PACKAGES[0])?,
            encoder: open(PACKAGES[1])?,
            decoder: open(PACKAGES[2])?,
            vocab: read_vocab(tokens)?,
            cache: DecoderCache::new()?,
        })
    }

    /// Transcribes up to 30 s of 16 kHz audio. `language` (a code such as "pl")
    /// skips detection.
    pub fn decode(&mut self, samples: &[f32], language: Option<&str>) -> Result<OfflineRecognizerResult, String> {
        let samples = &samples[..samples.len().min(SAMPLES)];
        let mut audio = CoreMlArray::zeros(&[SAMPLES as i64], MLMultiArrayDataType::Float16)?;
        for (half, &sample) in audio.f16_mut().iter_mut().zip(samples) {
            *half = f32_to_f16(sample);
        }
        let mel = self.mel.predict_arrays(&[("audio", &audio)], &["melspectrogram_features"])?;
        let encoded = self
            .encoder
            .predict_arrays(&[("melspectrogram_features", &mel[0])], &["encoder_output_embeds"])?
            .remove(0);

        self.cache.reset();
        let mut step = self.step(SOT, &encoded)?;
        let language = match language.and_then(|code| LANGUAGES.iter().position(|known| *known == code)) {
            Some(index) => index,
            None => argmax(&step.logits[FIRST_LANGUAGE..FIRST_LANGUAGE + LANGUAGES.len()]),
        };
        self.step((FIRST_LANGUAGE + language) as i32, &encoded)?;
        self.step(TRANSCRIBE, &encoded)?;
        step = self.step(NO_TIMESTAMPS, &encoded)?;

        // Row i of the alignment is the step that produced token i (sherpa's DTW layout).
        let mut tokens = Vec::new();
        let mut alignment = vec![step.alignment];
        while tokens.len() < MAX_TOKENS && self.cache.length < CONTEXT {
            let logits = &mut step.logits;
            // Text only: no timestamps or other special tokens.
            logits[EOT + 1..].fill(f32::NEG_INFINITY);
            if tokens.is_empty() {
                BEGIN_SUPPRESS.iter().for_each(|&token| logits[token] = f32::NEG_INFINITY);
            }
            let token = argmax(logits);
            if token == EOT {
                break;
            }
            tokens.push(token);
            step = self.step(token as i32, &encoded)?;
            alignment.push(step.alignment);
        }

        let frames = samples.len().div_ceil(SAMPLES_PER_FRAME).clamp(1, ENCODER_FRAMES);
        let jumps = token_jumps(&alignment, frames);
        let seconds = |frame: usize| (frame * SAMPLES_PER_FRAME) as f32 / 16_000.0;
        let audio_end = seconds(frames);
        let pieces: Vec<(&[u8], f32, f32)> = tokens
            .iter()
            .enumerate()
            .map(|(index, &token)| {
                let start = jumps.get(index).map_or(audio_end, |&frame| seconds(frame));
                let end = jumps.get(index + 1).map_or(audio_end, |&frame| seconds(frame));
                (self.vocab.get(token).map_or(&[][..], Vec::as_slice), start, end.max(start))
            })
            .collect();
        Ok(result_from_pieces(&pieces, LANGUAGES[language]))
    }

    fn step(&mut self, token: i32, encoded: &CoreMlArray) -> Result<Step, String> {
        let cache = &mut self.cache;
        let position = cache.length;
        if position >= CONTEXT {
            return Err("Whisper decoder context is full".into());
        }
        cache.input_id.i32_mut()[0] = token;
        cache.position.i32_mut()[0] = position as i32;
        let update_mask = cache.update_mask.f16_mut();
        update_mask.fill(0);
        update_mask[position] = f32_to_f16(1.0);
        cache.padding_mask.f16_mut()[position] = 0;

        let outputs = self.decoder.predict_arrays(
            &[
                ("input_ids", &cache.input_id),
                ("cache_length", &cache.position),
                ("key_cache", &cache.key),
                ("value_cache", &cache.value),
                ("kv_cache_update_mask", &cache.update_mask),
                ("encoder_output_embeds", encoded),
                ("decoder_key_padding_mask", &cache.padding_mask),
            ],
            &["logits", "key_cache_updates", "value_cache_updates", "alignment_heads_weights"],
        )?;
        // [1, CACHE_WIDTH, 1, 1] updates land in column `position` of [1, CACHE_WIDTH, 1, CONTEXT].
        for (output, target) in [(&outputs[1], &mut cache.key), (&outputs[2], &mut cache.value)] {
            output.read_f32(&mut cache.updates)?;
            let target = target.f16_mut();
            for (row, &value) in cache.updates.iter().enumerate().take(CACHE_WIDTH) {
                target[row * CONTEXT + position] = f32_to_f16(value);
            }
        }
        cache.length += 1;

        let mut step = Step { logits: Vec::new(), alignment: Vec::new() };
        outputs[0].read_f32(&mut step.logits)?;
        outputs[3].read_f32(&mut step.alignment)?;
        Ok(step)
    }
}

fn read_vocab(tokens: &Path) -> Result<Vec<Vec<u8>>, String> {
    let text = std::fs::read_to_string(tokens).map_err(|error| format!("{}: {error}", tokens.display()))?;
    let mut vocab = Vec::new();
    for line in text.lines() {
        let Some((encoded, id)) = line.rsplit_once(' ') else { continue };
        let id: usize = id.trim().parse().map_err(|_| format!("Bad tokens.txt line: {line}"))?;
        // sherpa writes a bare "=" for an empty token (id 50256).
        let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap_or_default();
        if vocab.len() <= id {
            vocab.resize(id + 1, Vec::new());
        }
        vocab[id] = bytes;
    }
    Ok(vocab)
}

fn argmax(values: &[f32]) -> usize {
    values
        .iter()
        .enumerate()
        .fold((0, f32::NEG_INFINITY), |best, (index, &value)| if value > best.1 { (index, value) } else { best })
        .0
}

/// sherpa-onnx's Whisper DTW (offline-whisper-dtw.cc) on the heads' averaged weights:
/// attention over the real audio, z-scored across tokens, median-filtered over time,
/// then the cheapest monotonic path. Returns, per row, the frame where it starts.
fn token_jumps(rows: &[Vec<f32>], frames: usize) -> Vec<usize> {
    let tokens = rows.len();
    if tokens < 2 {
        return vec![0; tokens];
    }
    let mut matrix: Vec<f32> = Vec::with_capacity(tokens * frames);
    for row in rows {
        let row = &row[..frames.min(row.len())];
        let sum: f32 = row.iter().sum::<f32>().max(f32::EPSILON);
        matrix.extend(row.iter().map(|value| value / sum));
        matrix.resize(matrix.len().div_ceil(frames) * frames, 0.0);
    }
    for frame in 0..frames {
        let column = (0..tokens).map(|token| matrix[token * frames + frame]);
        let mean = column.clone().sum::<f32>() / tokens as f32;
        let variance = column.map(|value| (value - mean).powi(2)).sum::<f32>() / tokens as f32;
        let scale = 1.0 / (variance + 1e-9).sqrt();
        for token in 0..tokens {
            let value = &mut matrix[token * frames + frame];
            *value = (*value - mean) * scale;
        }
    }
    for row in matrix.chunks_mut(frames) {
        median_filter(row, MEDIAN_WIDTH);
    }

    // cost[i][j] = -matrix; moves: diagonal, down (next token), right (next frame).
    let width = frames + 1;
    let mut total = vec![f32::INFINITY; (tokens + 1) * width];
    let mut moves = vec![0u8; (tokens + 1) * width];
    total[0] = 0.0;
    for i in 1..=tokens {
        for j in 1..=frames {
            let candidates = [total[(i - 1) * width + j - 1], total[(i - 1) * width + j], total[i * width + j - 1]];
            let mut best = 0;
            for (index, &value) in candidates.iter().enumerate() {
                if value < candidates[best] {
                    best = index;
                }
            }
            total[i * width + j] = candidates[best] - matrix[(i - 1) * frames + j - 1];
            moves[i * width + j] = best as u8;
        }
    }
    let (mut i, mut j) = (tokens, frames);
    let mut path = Vec::with_capacity(tokens + frames);
    while i > 0 && j > 0 {
        path.push((i - 1, j - 1));
        match moves[i * width + j] {
            0 => (i, j) = (i - 1, j - 1),
            1 => i -= 1,
            _ => j -= 1,
        }
    }
    path.reverse();
    let mut jumps = Vec::with_capacity(tokens);
    let mut previous = None;
    for (token, frame) in path {
        if previous != Some(token) {
            jumps.push(frame);
            previous = Some(token);
        }
    }
    jumps
}

fn median_filter(row: &mut [f32], width: usize) {
    let len = row.len();
    if len < 2 || width < 2 {
        return;
    }
    let source = row.to_vec();
    let half = (width / 2) as isize;
    let mut window = Vec::with_capacity(width);
    for (index, value) in row.iter_mut().enumerate() {
        window.clear();
        for offset in -half..=half {
            let mut at = index as isize + offset;
            if at < 0 {
                at = -at;
            } else if at >= len as isize {
                at = 2 * len as isize - 2 - at;
            }
            window.push(source[at.clamp(0, len as isize - 1) as usize]);
        }
        window.sort_by(f32::total_cmp);
        *value = window[window.len() / 2];
    }
}

/// Joins byte pieces into whole UTF-8 tokens (a Polish letter may span two
/// tokens), keeping each token's start and its last piece's end.
fn result_from_pieces(pieces: &[(&[u8], f32, f32)], language: &str) -> OfflineRecognizerResult {
    let mut tokens = Vec::new();
    let mut timestamps = Vec::new();
    let mut durations = Vec::new();
    let mut pending: Vec<u8> = Vec::new();
    let mut pending_start = 0.0;
    for (index, &(bytes, start, end)) in pieces.iter().enumerate() {
        if pending.is_empty() {
            pending_start = start;
        }
        pending.extend_from_slice(bytes);
        let complete = std::str::from_utf8(&pending).is_ok();
        // A token never needs more than a character's 4 bytes of continuation.
        if complete || pending.len() > 8 || index + 1 == pieces.len() {
            tokens.push(String::from_utf8_lossy(&pending).into_owned());
            timestamps.push(pending_start);
            durations.push(end - pending_start);
            pending.clear();
        }
    }
    OfflineRecognizerResult {
        text: tokens.concat(),
        tokens,
        timestamps: Some(timestamps),
        durations: Some(durations),
        lang: language.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_pieces_of_a_character() {
        // "ś" is 0xC5 0x9B, split over two tokens.
        let pieces: [(&[u8], f32, f32); 3] =
            [(b" Co", 0.0, 0.2), (&[0xC5], 0.2, 0.3), (&[0x9B, b'!'], 0.3, 0.5)];
        let result = result_from_pieces(&pieces, "pl");
        assert_eq!(result.tokens, [" Co", "ś!"]);
        assert_eq!(result.timestamps.unwrap(), [0.0, 0.2]);
        let durations = result.durations.unwrap();
        assert!((durations[1] - 0.3).abs() < 1e-6);
        assert_eq!(result.text, " Coś!");
    }

    #[test]
    fn dtw_follows_the_attention_diagonal() {
        // Three tokens attending to frames 0-9, 10-19 and 20-29; the rest is padding.
        let rows: Vec<Vec<f32>> = (0..3)
            .map(|token| (0..ENCODER_FRAMES).map(|frame| if frame / 10 == token { 1.0 } else { 0.01 }).collect())
            .collect();
        assert_eq!(token_jumps(&rows, 30), [0, 10, 20]);
    }

    #[test]
    fn language_tokens_follow_whisper_order() {
        assert_eq!(LANGUAGES[0], "en");
        assert_eq!(LANGUAGES[10], "pl");
        assert_eq!(FIRST_LANGUAGE + LANGUAGES.len(), 50_359); // <|translate|>
    }
}
