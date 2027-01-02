import {
  AudioSampleSink,
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  type EncodedAudioPacketSource,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  type StreamTargetChunk,
  VideoSample,
  VideoSampleSource,
} from "mediabunny";
import { createMediabunnyInput } from "../../lib/media/mediabunny-file-source.util";
import {
  createAudioSource,
  FrameCanvasCache,
  highQualityVideoBitrate,
  processAudioTrack,
  renderSizedEffectFrame,
  throwIfAborted,
  type FrameEffectSize,
  type InputAudioTrack,
} from "../../lib/media/video-frame-effect.util";
import { clipperPerf } from "../../shared/logger.util";
import type { ClipperFormatDef, ClipperPlatform } from "../../shared/formats.util";
import type { ClipperQualityPreset } from "../../settings/settings.util";
import type { ClipperClipWindow, RenderClipperResult } from "../types/render.types";
import { segmentsTotalDuration } from "../segmentation/clip-time.util";
import {
  drawClipperFrame,
  resolveClipperOutputSize,
} from "./frame-draw.util";
import { resolveClipperFrameGeometry } from "./frame-geometry.util";
import type { ClipperFrameContext } from "../types/render.types";
import { rebaseVideoSampleForWindow } from "./windowed-video.util";
import { applySeamFades, trimAudioSampleToWindow } from "../audio/windowed-samples.util";
import { ensureCaptionFontsReady } from "../../lib/captions/caption-presets.util";
import { ensureBrandingLogo } from "./branding-logo-cache.util";
import { evenInt, videoFrameSourceRectBroken } from "../../lib/media/video-draw.util";
import type { RenderDiagnostics, RenderFailureSource } from "../../shared/render-failure-report.util";
import { debugRenderFailure } from "../../shared/debug-render-failure.util";
import { createResumableVideoDecoder } from "./resumable-video-samples.util";
import { resolveClipperEncoderConfig } from "./encoder-config.util";
import { exportAudioConfig, assertExportAudioSupported } from "../../lib/media/video-frame-effect-audio.util";

const QUALITY_BITRATE_MULTIPLIER: Record<ClipperQualityPreset, number> = {
  draft: 0.55,
  standard: 1,
  high: 1.6,
};

function resolveEncodeBitrate(output: FrameEffectSize, quality: ClipperQualityPreset): number {
  const base = highQualityVideoBitrate(output.width, output.height);
  return Math.ceil((base * QUALITY_BITRATE_MULTIPLIER[quality]) / 1000) * 1000;
}

/**
 * Crop + scale a VideoFrame without Canvas 2D (WebCodecs visibleRect path).
 * Falls back to null when the crop rect is invalid for VideoFrame constraints.
 */
function cropScaleVideoFrame(
  frame: VideoFrame,
  crop: { sx: number; sy: number; sw: number; sh: number },
  output: FrameEffectSize,
  timestamp: number,
  duration: number | undefined,
): VideoFrame | null {
  const codedW = frame.codedWidth || frame.displayWidth;
  const codedH = frame.codedHeight || frame.displayHeight;
  let x = Math.max(0, Math.floor(crop.sx));
  let y = Math.max(0, Math.floor(crop.sy));
  let width = evenInt(Math.max(2, Math.floor(crop.sw)));
  let height = evenInt(Math.max(2, Math.floor(crop.sh)));
  if (x + width > codedW) width = evenInt(Math.max(2, codedW - x));
  if (y + height > codedH) height = evenInt(Math.max(2, codedH - y));
  if (width < 2 || height < 2) return null;
  // WebCodecs requires even offsets for many YUV formats.
  x = evenInt(x);
  y = evenInt(y);
  if (x + width > codedW || y + height > codedH) return null;
  // displayWidth/Height only change pixel aspect ratio, not encoded sample size.
  // A moving crop must be physically scaled through the fixed-size canvas.
  if (width !== output.width || height !== output.height) return null;
  try {
    return new VideoFrame(frame, {
      timestamp,
      duration,
      visibleRect: { x, y, width, height },
      displayWidth: output.width,
      displayHeight: output.height,
    });
  } catch {
    return null;
  }
}

/** Receives processed PCM samples; one decoded audio stream can feed several outputs. */
interface AudioSampleFanout {
  add(sample: AudioSample): Promise<void>;
  close(): void;
}

/**
 * Streams the audio track for one or more disjoint source windows into
 * `audioSink`, concatenating them into one continuous output timeline
 * (no gaps between segments, matching the video track's stitching).
 */
async function processAudioTrackInWindow(
  audioTrack: InputAudioTrack | null,
  audioSink: AudioSampleFanout | null,
  window: ClipperClipWindow,
  signal?: AbortSignal,
): Promise<void> {
  if (!audioTrack || !audioSink) return;
  const segments = window.segments;
  if (!segments.length) {
    audioSink.close();
    return;
  }

  const sampleSink = new AudioSampleSink(audioTrack);
  let cumulativeOutputSec = 0;

  for (const segment of segments) {
    const { startSec, endSec } = segment;
    let pending: AudioSample | null = null;
    let first = true;
    try {
      for await (const audioSample of sampleSink.samples(startSec, endSec)) {
        try {
          throwIfAborted(signal);
          const trim = trimAudioSampleToWindow(audioSample.timestamp, audioSample.duration, startSec, endSec);
          if (!trim) continue;
          const frameOffset = Math.max(0, Math.ceil(trim.offsetSec * audioSample.sampleRate - 1e-9));
          const frameEnd = Math.min(
            audioSample.numberOfFrames,
            Math.floor((trim.offsetSec + trim.durationSec) * audioSample.sampleRate + 1e-9),
          );
          const frameCount = frameEnd - frameOffset;
          if (frameCount <= 0) continue;
          const pcm = new Float32Array(frameCount * audioSample.numberOfChannels);
          audioSample.copyTo(pcm, { planeIndex: 0, format: "f32", frameOffset, frameCount });
          if (first) {
            applySeamFades(pcm, audioSample.numberOfChannels, audioSample.sampleRate, 0.006, 0);
            first = false;
          }
          const processed = new AudioSample({
            data: pcm,
            format: "f32",
            numberOfChannels: audioSample.numberOfChannels,
            sampleRate: audioSample.sampleRate,
            timestamp: cumulativeOutputSec + trim.outputTimestampSec,
          });
          const previous = pending;
          pending = processed;
          if (previous) {
            try { await audioSink.add(previous); }
            finally { previous.close(); }
          }
        } finally {
          audioSample.close();
        }
      }
      if (pending) {
        const pcm = new Float32Array(pending.numberOfFrames * pending.numberOfChannels);
        pending.copyTo(pcm, { planeIndex: 0, format: "f32" });
        applySeamFades(pcm, pending.numberOfChannels, pending.sampleRate, 0, 0.006);
        const faded = new AudioSample({ data: pcm, format: "f32", numberOfChannels: pending.numberOfChannels,
          sampleRate: pending.sampleRate, timestamp: pending.timestamp });
        pending.close();
        pending = null;
        try { await audioSink.add(faded); }
        finally { faded.close(); }
      }
    } finally {
      pending?.close();
    }
    cumulativeOutputSec += Math.max(0, endSec - startSec);
  }
  audioSink.close();
}

export interface ClipperFormatRenderTarget {
  formatDef: ClipperFormatDef;
  outputSink?: WritableStream<StreamTargetChunk>;
  onProgress?: (ratio: number) => void;
  onDiagnostics?: (diagnostics: RenderDiagnostics) => void;
}

export type ClipperFormatRenderOutcome =
  | { ok: true; result: RenderClipperResult }
  | { ok: false; error: unknown; source?: RenderFailureSource };

/** Encoder state for one export format fed from the shared decode loop. */
interface FormatLane {
  target: ClipperFormatRenderTarget;
  outputSize: FrameEffectSize;
  output: Output;
  outputTarget: StreamTarget | BufferTarget;
  videoSource: VideoSampleSource;
  audioSource: AudioSampleSource | EncodedAudioPacketSource | null;
  canvasCache: FrameCanvasCache;
  encodedFrames: number;
  drawMs: number;
  encodeWaitMs: number;
  failure: { error: unknown; source?: RenderFailureSource } | null;
  /** Settles once the output released its encoders and stopped writing. */
  cancelled: Promise<void> | null;
}

/** Encodes one export format from a trimmed clip file (optionally one or more sub-windows of a longer range file). */
export async function renderClipperFormat(
  trimmedFile: File,
  formatDef: ClipperFormatDef,
  render: ClipperFrameContext,
  options: {
    signal?: AbortSignal;
    onProgress?: (ratio: number) => void;
    clipWindow?: ClipperClipWindow;
    outputSink?: WritableStream<StreamTargetChunk>;
    onDiagnostics?: (diagnostics: RenderDiagnostics) => void;
  } = {},
): Promise<RenderClipperResult> {
  const [outcome] = await renderClipperFormats(
    trimmedFile,
    [{ formatDef, outputSink: options.outputSink, onProgress: options.onProgress, onDiagnostics: options.onDiagnostics }],
    render,
    { signal: options.signal, clipWindow: options.clipWindow },
  );
  if (!outcome!.ok) throw outcome!.error;
  return outcome!.result;
}

/**
 * Encodes several export formats from one decode of the source: every decoded frame and
 * audio sample is drawn/fed into each format's encoder. A failing format is dropped while
 * the others continue; outcomes are returned in `targets` order.
 */
export async function renderClipperFormats(
  trimmedFile: File,
  targets: ClipperFormatRenderTarget[],
  render: ClipperFrameContext,
  options: {
    signal?: AbortSignal;
    clipWindow?: ClipperClipWindow;
    /** Encode video in software from the start. */
    preferSoftware?: boolean;
    /** Decoding failed once and continued in software. */
    onDecoderRecovered?: (error: unknown) => void;
  } = {},
): Promise<ClipperFormatRenderOutcome[]> {
  const { signal: parentSignal, clipWindow, preferSoftware = false } = options;
  if (!clipWindow && targets.length > 1) {
    throw new Error("Rendering several formats at once requires a clip window.");
  }
  const stop = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, stop.signal]) : stop.signal;
  throwIfAborted(signal);
  await ensureCaptionFontsReady();
  const { branding } = render.settings;
  const brandingLogo =
    branding.kind === "logo" && branding.imagePath
      ? await ensureBrandingLogo(branding.imagePath)
      : null;
  const hasBranding =
    branding.kind === "text" ? branding.text.trim().length > 0 : brandingLogo != null;
  throwIfAborted(signal);

  const input = await createMediabunnyInput(trimmedFile, { forRender: true });
  const lanes: FormatLane[] = [];
  const configFailures = new Map<ClipperFormatRenderTarget, unknown>();

  const cancelLane = (lane: FormatLane): void => {
    lane.cancelled ??= lane.output.cancel().catch(() => {});
  };
  const failLane = (lane: FormatLane, error: unknown, source?: RenderFailureSource): void => {
    if (lane.failure) return;
    lane.failure = { error, source };
    cancelLane(lane);
  };
  /** Encoder errors raised while the render is being torn down would hide what stopped it. */
  const failEncoder = (lane: FormatLane, error: unknown, source: RenderFailureSource): void => {
    if (!signal.aborted) failLane(lane, error, source);
  };
  const liveLanes = (): FormatLane[] => lanes.filter((lane) => !lane.failure);

  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) throw new Error("No video track found.");
    const audioTrack = (await input.getAudioTracks())[0] ?? null;
    const transcodeAudio = audioTrack != null && (clipWindow != null || audioTrack.codec !== "aac");
    if (audioTrack && transcodeAudio) await assertExportAudioSupported(audioTrack.numberOfChannels);
    for (const target of targets) {
      target.onDiagnostics?.({
        source: { codec: videoTrack.codec, width: videoTrack.codedWidth, height: videoTrack.codedHeight },
      });
      target.onDiagnostics?.({
        stage: "configure",
        sourceKind: trimmedFile.size === 0 ? "native-path" : "blob",
        audio: audioTrack ? {
          sourceSampleRate: audioTrack.sampleRate, sourceChannels: audioTrack.numberOfChannels,
          outputSampleRate: transcodeAudio ? 48_000 : audioTrack.sampleRate,
          outputChannels: transcodeAudio ? (audioTrack.numberOfChannels === 1 ? 1 : 2) : audioTrack.numberOfChannels,
          mode: transcodeAudio ? "transcode" : "copy",
        } : undefined,
      });
    }
    const totalDuration = await input.computeDuration();

    const windowDuration = clipWindow
      ? Math.max(0.001, segmentsTotalDuration(clipWindow.segments))
      : Math.max(0.001, totalDuration);

    let audioMode: ReturnType<typeof createAudioSource>["audioMode"] = null;
    for (const target of targets) {
      try {
        const outputSize = resolveClipperOutputSize(target.formatDef, render.settings.formats.resolutionCap);
        const encoderConfig = await resolveClipperEncoderConfig(
          outputSize.width, outputSize.height,
          resolveEncodeBitrate(outputSize, render.settings.formats.quality), signal, preferSoftware,
        );
        const outputTarget = target.outputSink
          ? new StreamTarget(target.outputSink, { chunked: true })
          : new BufferTarget();
        const output = new Output({
          format: new Mp4OutputFormat({ fastStart: target.outputSink ? false : "in-memory" }),
          target: outputTarget,
        });
        const videoSource = new VideoSampleSource({
          ...encoderConfig,
          onEncoderConfig: (encoder) => target.onDiagnostics?.({ encoder: { ...encoder } }),
        });
        output.addVideoTrack(videoSource);
        const audio = clipWindow && audioTrack
          ? { audioSource: new AudioSampleSource(exportAudioConfig(audioTrack.numberOfChannels)), audioMode: "transcode" as const }
          : createAudioSource(audioTrack);
        audioMode = audio.audioMode;
        if (audio.audioSource) output.addAudioTrack(audio.audioSource);
        lanes.push({
          target, outputSize, output, outputTarget, videoSource, audioSource: audio.audioSource,
          canvasCache: new FrameCanvasCache(), encodedFrames: 0, drawMs: 0, encodeWaitMs: 0, failure: null, cancelled: null,
        });
      } catch (error) {
        throwIfAborted(signal);
        configFailures.set(target, error);
      }
    }

    const onAbort = () => {
      for (const lane of lanes) cancelLane(lane);
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const hasPartBadge = render.settings.partsOverlay.enabled && render.partNumber != null;
    // WebKit also ignores `visibleRect`, so the canvas-free crop is only safe where crops work.
    const croppedFramesBroken = videoFrameSourceRectBroken();
    const skipCanvas = !croppedFramesBroken
      && !render.skipAutoReframing && !render.settings.captions.enabled && !hasBranding && !hasPartBadge;
    let decodeWaitMs = 0;
    const debugFailure = debugRenderFailure();
    const decoder = createResumableVideoDecoder(videoTrack, {
      onRecovered: options.onDecoderRecovered,
      failAfterSamples: debugFailure === "decoder" ? 45 : undefined,
    });

    /** Throws the first lane error once no format is left to encode, which stops decoding. */
    const ensureLiveLanes = (): void => {
      if (lanes.length > 0 && liveLanes().length === 0) throw lanes[0]!.failure!.error;
    };

    const encodeLane = async (
      lane: FormatLane,
      frame: VideoFrame,
      sourceTimestamp: number,
      outputTimestamp: number,
      outputDuration: number,
    ): Promise<void> => {
      const { formatDef } = lane.target;
      const drawStartedAt = performance.now();
      let base: VideoFrame | null = null;
      if (skipCanvas) {
        const geometry = resolveClipperFrameGeometry(
          formatDef,
          { width: frame.displayWidth, height: frame.displayHeight },
          lane.outputSize,
          sourceTimestamp,
          render,
        );
        if (geometry.mode === "single-crop" && geometry.panels.length === 1) {
          base = cropScaleVideoFrame(
            frame,
            geometry.panels[0]!.source,
            lane.outputSize,
            frame.timestamp,
            frame.duration ?? undefined,
          );
        }
      }
      if (!base) {
        base = renderSizedEffectFrame(
          frame,
          lane.outputSize,
          (ctx, videoFrame, source, out) => {
            drawClipperFrame(formatDef, ctx, videoFrame, source, out, sourceTimestamp, render);
          },
          lane.canvasCache,
        );
      }
      try {
        const outSample = new VideoSample(base, {
          timestamp: outputTimestamp,
          duration: outputDuration,
        });
        lane.drawMs += performance.now() - drawStartedAt;
        try {
          lane.target.onDiagnostics?.({ stage: "encode", sample: { width: outSample.codedWidth, height: outSample.codedHeight } });
          if (debugFailure === "encoder" && !preferSoftware && lane.encodedFrames === 45) {
            throw new DOMException("Encoding error. (debug)", "OperationError");
          }
          const addStartedAt = performance.now();
          await lane.videoSource.add(outSample);
          lane.encodeWaitMs += performance.now() - addStartedAt;
          lane.encodedFrames++;
        } finally {
          outSample.close();
        }
      } finally {
        base.close();
      }
    };

    const encodeSample = async (
      sample: VideoSample,
      sourceTimestamp: number,
      outputTimestamp: number,
      outputDuration: number,
    ): Promise<void> => {
      const frame = sample.toVideoFrame();
      try {
        await Promise.all(liveLanes().map((lane) =>
          encodeLane(lane, frame, sourceTimestamp, outputTimestamp, outputDuration)
            .catch((error: unknown) => failEncoder(lane, error, "video"))));
      } finally {
        frame.close();
      }
      ensureLiveLanes();
    };

    const reportProgress = (ratio: number): void => {
      for (const lane of liveLanes()) lane.target.onProgress?.(ratio);
    };

    const closeSources = (pick: (lane: FormatLane) => { close(): void } | null): void => {
      for (const lane of liveLanes()) {
        try { pick(lane)?.close(); }
        catch (error) { failLane(lane, error); }
      }
      ensureLiveLanes();
    };

    const processVideo = async (): Promise<void> => {
      let waitStartedAt = performance.now();

      if (!clipWindow) {
        for await (const sample of decoder.samples()) {
          decodeWaitMs += performance.now() - waitStartedAt;
          const t = sample.timestamp;
          try {
            throwIfAborted(signal);
            await encodeSample(sample, t, t, sample.duration);
          } finally {
            sample.close();
          }
          reportProgress(Math.min(0.99, t / windowDuration));
          waitStartedAt = performance.now();
        }
        closeSources((lane) => lane.videoSource);
        return;
      }

      let cumulativeOutputSec = 0;
      for (const segment of clipWindow.segments) {
        const { startSec: segStart, endSec: segEnd } = segment;

        for await (const sample of decoder.samples(segStart, segEnd)) {
          decodeWaitMs += performance.now() - waitStartedAt;
          if (signal.aborted) { sample.close(); throwIfAborted(signal); }

          const t = sample.timestamp;
          const sampleEnd = t + sample.duration;
          if (sampleEnd <= segStart) {
            sample.close();
            waitStartedAt = performance.now();
            continue;
          }
          if (t >= segEnd) {
            sample.close();
            break;
          }

          const rebased = rebaseVideoSampleForWindow(t, sample.duration, segStart, segEnd);
          if (!rebased) {
            sample.close();
            waitStartedAt = performance.now();
            continue;
          }

          const outputTimestamp = Math.max(0, cumulativeOutputSec + rebased.timestamp);
          try {
            await encodeSample(sample, t, outputTimestamp, rebased.duration);
          } finally {
            sample.close();
          }

          reportProgress(Math.min(0.99, outputTimestamp / windowDuration));
          waitStartedAt = performance.now();
        }
        cumulativeOutputSec += Math.max(0, segEnd - segStart);
        waitStartedAt = performance.now();
      }
      closeSources((lane) => lane.videoSource);
    };

    const audioFanout: AudioSampleFanout = {
      async add(sample) {
        await Promise.all(liveLanes().map((lane) =>
          (lane.audioSource as AudioSampleSource).add(sample)
            .catch((error: unknown) => failEncoder(lane, error, "audio"))));
        ensureLiveLanes();
      },
      close() {
        closeSources((lane) => lane.audioSource);
      },
    };

    try {
      if (lanes.length > 0) {
        reportProgress(0);
        const loopStartedAt = performance.now();
        throwIfAborted(signal);
        await Promise.all(lanes.map((lane) => lane.output.start().catch((error: unknown) => failLane(lane, error))));
        ensureLiveLanes();
        let failure: { error: unknown } | undefined;
        const guard = async (task: () => Promise<void>) => {
          try { await task(); }
          catch (error) {
            failure ??= { error };
            stop.abort();
            throw error;
          }
        };
        await Promise.allSettled([
          guard(processVideo),
          guard(() => clipWindow
            ? processAudioTrackInWindow(audioTrack, audioTrack ? audioFanout : null, clipWindow, signal)
            : processAudioTrack(audioTrack, lanes[0]!.audioSource, audioMode, signal)),
        ]);
        if (failure) throw failure.error;

        throwIfAborted(signal);
        const finalizeStartedAt = performance.now();
        const loopSec = (finalizeStartedAt - loopStartedAt) / 1000;
        await Promise.all(liveLanes().map(async (lane) => {
          lane.target.onDiagnostics?.({ stage: "finalize" });
          try {
            if (debugFailure === "finalize" && !preferSoftware) {
              throw new DOMException("Flushing error. (debug)", "EncodingError");
            }
            await lane.output.finalize();
          } catch (error) { failLane(lane, error, "finalize"); }
        }));
        const finalizeMs = Math.round(performance.now() - finalizeStartedAt);
        for (const lane of lanes) {
          clipperPerf(`render ${lane.target.formatDef.id}`, {
            ok: !lane.failure,
            formats: lanes.length,
            frames: lane.encodedFrames,
            loopSec: Number(loopSec.toFixed(2)),
            fps: Number((lane.encodedFrames / Math.max(0.001, loopSec)).toFixed(1)),
            decodeWaitMs: Math.round(decodeWaitMs),
            drawMs: Math.round(lane.drawMs),
            encodeWaitMs: Math.round(lane.encodeWaitMs),
            finalizeMs,
            skipCanvas,
            croppedFramesBroken,
            size: `${lane.outputSize.width}x${lane.outputSize.height}`,
          });
        }
      }
    } catch (error) {
      for (const lane of lanes) {
        if (!lane.failure && lane.output.state !== "finalized") {
          failLane(lane, error, decoder.failure?.error === error ? "decoder" : undefined);
        }
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    // A retry may reuse the encoder sessions and the file name, so wait for both to be released.
    await Promise.all(lanes.map((lane) => lane.cancelled));

    return targets.map((target): ClipperFormatRenderOutcome => {
      const configError = configFailures.get(target);
      if (configFailures.has(target)) return { ok: false, error: configError };
      const lane = lanes.find((item) => item.target === target)!;
      if (lane.failure) {
        // Cancelling the outputs on abort can surface as encoder errors; report the abort itself.
        const aborted = parentSignal?.aborted ? new DOMException("Conversion aborted", "AbortError") : null;
        return { ok: false, error: aborted ?? lane.failure.error, source: lane.failure.source };
      }
      if (target.outputSink) return { ok: true, result: { kind: "disk-encoded" } };
      if (!(lane.outputTarget instanceof BufferTarget) || !lane.outputTarget.buffer) {
        return { ok: false, error: new Error("Render produced no output.") };
      }
      return { ok: true, result: { kind: "memory", blob: new Blob([lane.outputTarget.buffer], { type: "video/mp4" }) } };
    });
  } catch (error) {
    for (const lane of lanes) {
      if (lane.output.state !== "finalized") cancelLane(lane);
      await lane.cancelled;
    }
    throw error;
  } finally {
    input.dispose();
  }
}
