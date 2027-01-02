import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { findActiveWordIndex } from "../engine/transcript";
import type { WordCue } from "../lib/media/transcription-export.util";
import { subscribeVideoTime } from "../shared/video-time.util";

const PLAYING_ATTRIBUTE = "data-playing";

/**
 * Marks the word spoken at the current video position with `data-playing`. Works directly on
 * the DOM, so playback never re-renders the transcript.
 */
export function usePlaybackWordHighlight({
  video,
  containerRef,
  words,
  offsetSec = 0,
  indexAttribute,
  enabled = true,
}: {
  video: HTMLVideoElement | RefObject<HTMLVideoElement | null> | null;
  containerRef: RefObject<HTMLElement | null>;
  words: readonly WordCue[];
  /** Added to word times to get video time. */
  offsetSec?: number;
  /** Attribute holding each word element's index in `words`. */
  indexAttribute: string;
  enabled?: boolean;
}) {
  const markedRef = useRef<{ index: number; element: Element | null }>({
    index: -1,
    element: null,
  });

  const mark = useCallback(
    (index: number) => {
      const element =
        index >= 0
          ? (containerRef.current?.querySelector(`[${indexAttribute}="${index}"]`) ?? null)
          : null;
      const previous = markedRef.current.element;
      if (previous !== element) previous?.removeAttribute(PLAYING_ATTRIBUTE);
      element?.setAttribute(PLAYING_ATTRIBUTE, "");
      markedRef.current = { index, element };
    },
    [containerRef, indexAttribute],
  );

  // Runs after every render: editing a word replaces its element, which drops the attribute.
  useLayoutEffect(() => {
    const element = video && "current" in video ? video.current : video;
    mark(
      enabled && element ? findActiveWordIndex(words, element.currentTime - offsetSec) : -1,
    );
  });

  useEffect(() => {
    const element = video && "current" in video ? video.current : video;
    if (!enabled || !element) return;
    return subscribeVideoTime(element, (timeSec) => {
      const index = findActiveWordIndex(words, timeSec - offsetSec);
      if (index !== markedRef.current.index) mark(index);
    });
  }, [enabled, mark, offsetSec, video, words]);
}
