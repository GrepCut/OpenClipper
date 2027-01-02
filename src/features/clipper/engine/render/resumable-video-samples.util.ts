import { type InputVideoTrack, type VideoSample, VideoSampleSink } from "mediabunny";

const SOFTWARE_DECODER = { hardwareAcceleration: "prefer-software" } as const;

export interface ResumableVideoDecoder {
  samples(startSec?: number, endSec?: number): AsyncGenerator<VideoSample, void, unknown>;
  /** The decoder error that ended the render, if decoding could not be resumed. */
  readonly failure: { error: unknown } | null;
}

async function canDecodeInSoftware(track: InputVideoTrack): Promise<boolean> {
  const config = await track.getDecoderConfig();
  if (!config) return false;
  try {
    return (await VideoDecoder.isConfigSupported({ ...config, ...SOFTWARE_DECODER })).supported === true;
  } catch {
    return false;
  }
}

/**
 * Decodes a track like `VideoSampleSink`, but survives one decoder failure: WebCodecs closes a
 * decoder for good when the hardware rejects a frame, so decoding continues in software right
 * after the last delivered sample. Encoders fed from these samples never notice.
 */
export function createResumableVideoDecoder(
  track: InputVideoTrack,
  options: { onRecovered?: (error: unknown) => void; failAfterSamples?: number } = {},
): ResumableVideoDecoder {
  let sink = new VideoSampleSink(track);
  let software = false;
  let failure: { error: unknown } | null = null;
  let untilDebugFailure = options.failAfterSamples ?? Infinity;

  async function* samples(startSec = -Infinity, endSec = Infinity): AsyncGenerator<VideoSample, void, unknown> {
    let lastTimestamp: number | null = null;
    while (true) {
      const iterator = sink.samples(lastTimestamp ?? startSec, endSec);
      const resumedAfter = lastTimestamp;
      try {
        while (true) {
          let next: IteratorResult<VideoSample, void>;
          try {
            if (untilDebugFailure-- <= 0) {
              untilDebugFailure = Infinity;
              throw new DOMException("Decoding error. (debug)", "EncodingError");
            }
            next = await iterator.next();
          } catch (error) {
            const codecFailed = error instanceof DOMException && error.name === "EncodingError";
            if (software || !codecFailed || !await canDecodeInSoftware(track)) {
              failure = { error };
              throw error;
            }
            software = true;
            sink = new VideoSampleSink(track, SOFTWARE_DECODER);
            options.onRecovered?.(error);
            break;
          }
          if (next.done) return;
          const sample = next.value;
          // The resumed range starts at the last delivered sample; do not encode it twice.
          if (resumedAfter !== null && sample.timestamp <= resumedAfter) {
            sample.close();
            continue;
          }
          lastTimestamp = sample.timestamp;
          yield sample;
        }
      } finally {
        // Releases queued frames and wakes the packet pump, which outlives a failed decoder.
        await iterator.return();
      }
    }
  }

  return {
    samples,
    get failure() { return failure; },
  };
}
