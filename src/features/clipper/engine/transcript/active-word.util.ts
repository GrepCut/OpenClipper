import type { WordCue } from "../../lib/media/transcription-export.util";

/** A seek to a word's start can land a hair before it. */
const START_TOLERANCE_SEC = 0.02;
/** Short pauses between words keep the previous word active, so the highlight does not flicker. */
const MAX_HELD_GAP_SEC = 0.5;

/** Index of the last word with `start <= timeSec` (`words` sorted by start), or -1. */
export function lastStartedWordIndex(words: readonly WordCue[], timeSec: number): number {
  let low = 0;
  let high = words.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (words[middle]!.start <= timeSec) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/** Index of the word spoken at `timeSec` (same time base as `words`, sorted by start), or -1. */
export function findActiveWordIndex(words: readonly WordCue[], timeSec: number): number {
  const found = lastStartedWordIndex(words, timeSec + START_TOLERANCE_SEC);
  if (found < 0) return -1;

  const { end } = words[found]!;
  if (timeSec < end) return found;
  const next = words[found + 1];
  return next && next.start - end <= MAX_HELD_GAP_SEC ? found : -1;
}
