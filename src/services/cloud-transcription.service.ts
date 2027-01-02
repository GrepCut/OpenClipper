import type {
  Transcription,
  TranscriptionSegment,
  TranscriptionWord,
} from "./types/transcription.types";
import type { CloudTranscriptionProvider } from "./transcription-api-keys.service";
import type { PreparedCloudAudioChunk } from "./cloud-transcribe-audio.util";

import {
  DEFAULT_CLOUD_WHISPER_MODEL,
  type CloudWhisperModel,
} from "./cloud-whisper-models.util";

export const GROQ_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const CLOUD_FETCH_TIMEOUT_MS = 5 * 60 * 1000;

function cloudFetchSignal(userSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(CLOUD_FETCH_TIMEOUT_MS);
  return userSignal ? AbortSignal.any([userSignal, timeoutSignal]) : timeoutSignal;
}

interface CloudWhisperWord {
  word: string;
  start: number;
  end: number;
}

export interface CloudWhisperResponse {
  language?: string;
  text?: string;
  words?: CloudWhisperWord[];
}

const PROVIDER_CONFIG: Record<
  CloudTranscriptionProvider,
  { endpoint: string; modelPrefix: string; openRouterHeaders?: boolean }
> = {
  groq: {
    endpoint: "https://api.groq.com/openai/v1/audio/transcriptions",
    modelPrefix: "",
  },
  openrouter: {
    endpoint: "https://openrouter.ai/api/v1/audio/transcriptions",
    modelPrefix: "openai/",
    openRouterHeaders: true,
  },
};

/** Model id in the provider's own naming, e.g. `openai/whisper-large-v3` on OpenRouter. */
export function cloudModelId(
  provider: CloudTranscriptionProvider,
  model: CloudWhisperModel = DEFAULT_CLOUD_WHISPER_MODEL,
): string {
  return `${PROVIDER_CONFIG[provider].modelPrefix}${model}`;
}

function assertWordTimestamps(words: CloudWhisperWord[] | undefined): void {
  if (!words?.length) {
    throw new Error("Cloud transcription returned no word timestamps.");
  }
  const hasTimestamps = words.some(
    (word) => Number.isFinite(word.start) && Number.isFinite(word.end),
  );
  if (!hasTimestamps) {
    throw new Error("Cloud transcription returned invalid word timestamps.");
  }
}

export function mapCloudWhisperResponseToTranscription(
  response: CloudWhisperResponse,
  mediaFileId: string,
  engine: CloudTranscriptionProvider,
  timeOffsetSec = 0,
): Transcription {
  assertWordTimestamps(response.words);
  const words: TranscriptionWord[] = (response.words ?? []).map((word) => ({
    text: word.word,
    startTime: word.start + timeOffsetSec,
    endTime: word.end + timeOffsetSec,
  }));
  const segments: TranscriptionSegment[] = words.map((word) => ({
    id: crypto.randomUUID(),
    startTime: word.startTime,
    endTime: word.endTime,
    text: word.text,
  }));
  return {
    id: crypto.randomUUID(),
    mediaFileId,
    language: response.language,
    engine,
    segments,
    words,
  };
}

export function mergeCloudChunkTranscriptions(
  chunks: Transcription[],
): Transcription {
  if (!chunks.length) {
    throw new Error("Cloud transcription returned no chunks.");
  }
  const words = chunks
    .flatMap((chunk) => chunk.words ?? [])
    .sort((left, right) => left.startTime - right.startTime);
  const segments: TranscriptionSegment[] = words.map((word) => ({
    id: crypto.randomUUID(),
    startTime: word.startTime,
    endTime: word.endTime,
    text: word.text,
  }));
  return {
    id: crypto.randomUUID(),
    mediaFileId: chunks[0]!.mediaFileId,
    language: chunks.find((chunk) => chunk.language)?.language,
    engine: chunks[0]!.engine,
    segments,
    words,
  };
}

function buildFormData(
  provider: CloudTranscriptionProvider,
  audioBytes: Uint8Array,
  mimeType: string,
  filename: string,
  cloudModel?: CloudWhisperModel,
): FormData {
  const formData = new FormData();
  formData.append("file", new Blob([audioBytes], { type: mimeType }), filename);
  formData.append("model", cloudModelId(provider, cloudModel));
  formData.append("response_format", "verbose_json");
  formData.append("timestamp_granularities[]", "word");
  return formData;
}

function formatCloudError(provider: CloudTranscriptionProvider, status: number, body: string): string {
  if (status === 401 || status === 403) {
    return `${provider === "groq" ? "Groq" : "OpenRouter"} rejected the API key. Check Settings.`;
  }
  if (status === 429) {
    return `${provider === "groq" ? "Groq" : "OpenRouter"} rate limit reached. Try again later.`;
  }
  if (status === 413 || body.toLowerCase().includes("file too large")) {
    return "Audio file is too large for cloud transcription (Groq limit: 25 MB).";
  }
  return `${provider === "groq" ? "Groq" : "OpenRouter"} transcription failed (${status}): ${body}`;
}

export async function transcribeWithCloudProvider(
  provider: CloudTranscriptionProvider,
  apiKey: string,
  audioBytes: Uint8Array,
  mediaFileId: string,
  options?: {
    signal?: AbortSignal;
    mimeType?: string;
    filename?: string;
    timeOffsetSec?: number;
    cloudModel?: CloudWhisperModel;
    onProgress?: (phase: "uploading" | "waiting", ratio: number) => void;
  },
): Promise<Transcription> {
  if (!audioBytes.byteLength) {
    throw new Error("Transcription audio is empty.");
  }
  if (provider === "groq" && audioBytes.byteLength > GROQ_MAX_UPLOAD_BYTES) {
    throw new Error(
      `Audio file is too large for Groq (${Math.ceil(audioBytes.byteLength / (1024 * 1024))} MB). Maximum is 25 MB.`,
    );
  }

  const config = PROVIDER_CONFIG[provider];
  const mimeType = options?.mimeType ?? "audio/mpeg";
  const filename = options?.filename ?? "transcribe-audio.mp3";
  options?.onProgress?.("uploading", 0.1);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
  };
  if (config.openRouterHeaders) {
    headers["HTTP-Referer"] = "https://www.grepcut.com";
    headers["X-Title"] = "Open Clipper";
  }

  options?.onProgress?.("uploading", 0.35);
  const response = await fetch(config.endpoint, {
    method: "POST",
    headers,
    body: buildFormData(provider, audioBytes, mimeType, filename, options?.cloudModel),
    signal: cloudFetchSignal(options?.signal),
  });

  options?.onProgress?.("waiting", 0.7);
  const body = await response.text();
  if (!response.ok) {
    throw new Error(formatCloudError(provider, response.status, body));
  }

  const payload = JSON.parse(body) as CloudWhisperResponse;
  options?.onProgress?.("waiting", 1);
  return mapCloudWhisperResponseToTranscription(
    payload,
    mediaFileId,
    provider,
    options?.timeOffsetSec ?? 0,
  );
}

export async function transcribeCloudAudioChunks(
  provider: CloudTranscriptionProvider,
  apiKey: string,
  chunks: PreparedCloudAudioChunk[],
  mediaFileId: string,
  options?: {
    signal?: AbortSignal;
    cloudModel?: CloudWhisperModel;
    onProgress?: (
      phase: "uploading" | "waiting",
      ratio: number,
      chunkIndex: number,
      chunkCount: number,
    ) => void;
  },
): Promise<Transcription> {
  if (!chunks.length) {
    throw new Error("No cloud audio chunks were prepared.");
  }
  const chunkCount = chunks.length;
  const transcriptions: Transcription[] = [];
  for (const chunk of chunks) {
    if (options?.signal?.aborted) {
      throw new DOMException("Conversion aborted", "AbortError");
    }
    const transcription = await transcribeWithCloudProvider(
      provider,
      apiKey,
      chunk.bytes,
      mediaFileId,
      {
        signal: options?.signal,
        mimeType: "audio/mpeg",
        filename: `transcribe-audio-${chunk.index + 1}.mp3`,
        timeOffsetSec: chunk.startSec,
        cloudModel: options?.cloudModel,
        onProgress: (phase, ratio) => {
          const overall =
            (chunk.index + ratio) / chunkCount;
          options?.onProgress?.(phase, overall, chunk.index, chunkCount);
        },
      },
    );
    transcriptions.push(transcription);
  }
  return mergeCloudChunkTranscriptions(transcriptions);
}
