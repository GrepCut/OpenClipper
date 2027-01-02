import { create } from "zustand";
import { persist } from "zustand/middleware";

export const TRANSCRIPT_TEXT_SIZE_MIN_PX = 14;
export const TRANSCRIPT_TEXT_SIZE_MAX_PX = 24;
export const TRANSCRIPT_TEXT_SIZE_STEP_PX = 2;
export const TRANSCRIPT_TEXT_SIZE_DEFAULT_PX = 14;

interface TranscriptTextSizeState {
  textSizePx: number;
  setTextSizePx: (sizePx: number) => void;
}

function normalizeTextSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return TRANSCRIPT_TEXT_SIZE_DEFAULT_PX;
  }
  return Math.min(
    TRANSCRIPT_TEXT_SIZE_MAX_PX,
    Math.max(TRANSCRIPT_TEXT_SIZE_MIN_PX, Math.round(value)),
  );
}

/**
 * Transcript reading size. Kept out of `ClipperSettings` on purpose: it is a display
 * preference and must not affect projects or rendered captions.
 */
export const useTranscriptTextSizeStore = create<TranscriptTextSizeState>()(
  persist(
    (set) => ({
      textSizePx: TRANSCRIPT_TEXT_SIZE_DEFAULT_PX,
      setTextSizePx: (sizePx) => set({ textSizePx: normalizeTextSize(sizePx) }),
    }),
    {
      name: "clipper-transcript-text-size",
      version: 1,
      merge: (persisted, current) => ({
        ...current,
        textSizePx: normalizeTextSize(
          (persisted as Partial<TranscriptTextSizeState> | undefined)?.textSizePx,
        ),
      }),
    },
  ),
);
