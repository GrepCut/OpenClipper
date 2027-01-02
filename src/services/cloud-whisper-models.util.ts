/** Whisper models offered by both Groq and OpenRouter. */
export const CLOUD_WHISPER_MODELS = [
  {
    id: "whisper-large-v3-turbo",
    label: "Large v3 Turbo",
    hint: "Fastest and cheapest. Good for most clips.",
  },
  {
    id: "whisper-large-v3",
    label: "Large v3",
    hint: "Best accuracy, slower. Pick it when the transcript has mistakes.",
  },
] as const;

export type CloudWhisperModel = (typeof CLOUD_WHISPER_MODELS)[number]["id"];

export const DEFAULT_CLOUD_WHISPER_MODEL: CloudWhisperModel = "whisper-large-v3-turbo";

export function isCloudWhisperModel(value: unknown): value is CloudWhisperModel {
  return CLOUD_WHISPER_MODELS.some((model) => model.id === value);
}
