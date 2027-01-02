import {
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  canEncodeAudio,
  type AudioEncodingConfig,
} from "mediabunny";
import { ensureSoftwareAacEncoder } from "../convert/aac-encoder.util";
import {
  AAC_BITRATE,
  throwIfAborted,
  type AudioTrackMode,
  type InputAudioTrack,
} from "./video-frame-effect.types";

export const EXPORT_AUDIO_SAMPLE_RATE = 48_000;

const AAC_FRAME_SAMPLES = 1024;

/** Keep WebCodecs input small even when Mediabunny's resampler emits several seconds at once. */
function splitAacInput(sample: AudioSample): AudioSample | AudioSample[] {
  if (sample.numberOfFrames <= AAC_FRAME_SAMPLES) return sample;

  const chunks: AudioSample[] = [];
  const { numberOfFrames, numberOfChannels, sampleRate, timestamp } = sample;
  let frameOffset = 0;
  while (frameOffset < numberOfFrames) {
    const remaining = numberOfFrames - frameOffset;
    const frameCount = remaining === AAC_FRAME_SAMPLES + 1
      ? AAC_FRAME_SAMPLES - 1
      : Math.min(AAC_FRAME_SAMPLES, remaining);
    const data = new Float32Array(frameCount * numberOfChannels);
    sample.copyTo(data, { planeIndex: 0, format: "f32", frameOffset, frameCount });
    chunks.push(new AudioSample({
      data,
      format: "f32",
      numberOfChannels,
      sampleRate,
      timestamp: timestamp + frameOffset / sampleRate,
    }));
    frameOffset += frameCount;
  }
  return chunks;
}

export function exportAudioConfig(channels: number): AudioEncodingConfig {
  return {
    codec: "aac", bitrate: AAC_BITRATE,
    transform: {
      sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
      numberOfChannels: channels === 1 ? 1 : 2,
      process: splitAacInput,
    },
  };
}

export async function assertExportAudioSupported(channels: number): Promise<void> {
  const canEncode = () => canEncodeAudio("aac", {
    bitrate: AAC_BITRATE, sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
    numberOfChannels: channels === 1 ? 1 : 2,
  });
  if (await canEncode()) return;
  // Some systems (e.g. Windows without the Media Feature Pack) ship no AAC encoder at all.
  let cause: unknown;
  try {
    await ensureSoftwareAacEncoder();
    if (await canEncode()) return;
  } catch (error) {
    cause = error;
  }
  throw new Error("This WebView cannot encode AAC at 48 kHz. Update the system WebView and retry. Your project is preserved.", { cause });
}

export async function processAudioTrack(
  audioTrack: InputAudioTrack | null,
  audioSource: EncodedAudioPacketSource | AudioSampleSource | null,
  audioMode: AudioTrackMode,
  signal?: AbortSignal,
): Promise<void> {
  if (!audioTrack || !audioSource) return;

  if (audioMode === "copy") {
    const src = audioSource as EncodedAudioPacketSource;
    const packetSink = new EncodedPacketSink(audioTrack);
    const decoderConfig = (await audioTrack.getDecoderConfig()) ?? undefined;
    let first = true;
    let timeOffset = 0;
    for await (const packet of packetSink.packets()) {
      throwIfAborted(signal);
      if (first && packet.timestamp < 0) {
        timeOffset = -packet.timestamp;
      }
      const processed =
        timeOffset > 0 ? packet.clone({ timestamp: packet.timestamp + timeOffset }) : packet;
      await src.add(processed, first && decoderConfig ? { decoderConfig } : undefined);
      first = false;
    }
  } else {
    const src = audioSource as AudioSampleSource;
    const sampleSink = new AudioSampleSink(audioTrack);
    let timeOffset = 0;
    let sampleCount = 0;
    for await (const audioSample of sampleSink.samples()) {
      try {
        sampleCount++;
        throwIfAborted(signal);
        if (sampleCount === 1 && audioSample.timestamp < 0) {
          timeOffset = -audioSample.timestamp;
        }
        if (timeOffset > 0) {
          audioSample.setTimestamp(audioSample.timestamp + timeOffset);
        }
        await src.add(audioSample);
      } finally {
        audioSample.close();
      }
    }
  }
  audioSource.close();
}

/** Builds the right audio source/mode pair for a track: AAC packets are copied, anything else is transcoded to AAC. */
export function createAudioSource(
  audioTrack: InputAudioTrack | null,
): { audioSource: EncodedAudioPacketSource | AudioSampleSource | null; audioMode: AudioTrackMode } {
  const audioMode: AudioTrackMode = audioTrack ? (audioTrack.codec === "aac" ? "copy" : "transcode") : null;
  const audioSource =
    audioMode === "copy"
      ? new EncodedAudioPacketSource("aac")
      : audioMode === "transcode"
        ? new AudioSampleSource(exportAudioConfig(audioTrack!.numberOfChannels))
        : null;
  return { audioSource, audioMode };
}
