import React, { useEffect, useState } from "react";
import { Slider, VStack } from "@chakra-ui/react";
import {
  localTimeToSourceTime,
  sourceTimeToLocalTime,
} from "../../engine/segmentation";
import { clipperTheme } from "../../shared/theme.util";
import { subscribeVideoTime } from "../../shared/video-time.util";
import { useClipperUi } from "../../shared/use-clipper-ui.hook";
import type { ClipperPreviewTimelineProps } from "./clipper-preview.types";

/**
 * Oś czasu klipu z playheadem. Wydzielona i zmemoizowana, bo playhead
 * aktualizuje się co klatkę wideo (rAF podczas odtwarzania) — trzymanie go
 * w stanie rodzica re-renderowało cały subtree preview (selektor klipów,
 * karty formatów, panel ustawień) z częstotliwością klatek.
 */
export const ClipperPreviewTimeline = React.memo(function ClipperPreviewTimeline({
  videoRef,
  segments,
  clipDuration,
  activeClipIndex,
}: ClipperPreviewTimelineProps) {
  const { theme } = useClipperUi();
  const [localPlayhead, setLocalPlayhead] = useState(() => Math.min(3, clipDuration * 0.15));

  useEffect(() => {
    setLocalPlayhead(Math.min(3, clipDuration * 0.15));
  }, [activeClipIndex, clipDuration]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    return subscribeVideoTime(video, (timeSec) => {
      setLocalPlayhead(
        Math.max(0, Math.min(clipDuration, sourceTimeToLocalTime(segments, timeSec))),
      );
    });
  }, [videoRef, segments, clipDuration, activeClipIndex]);

  const handleScrub = (localValue: number) => {
    const video = videoRef.current;
    if (!video) return;
    setLocalPlayhead(localValue);
    video.currentTime = localTimeToSourceTime(segments, localValue);
  };

  return (
    <VStack align="stretch" gap={2}>
      <Slider.Root
        min={0}
        max={clipDuration}
        step={0.05}
        value={[localPlayhead]}
        onValueChange={(d) => handleScrub(d.value[0] ?? 0)}
      >
        <Slider.Control>
          <Slider.Track bg={theme.surface.active} borderRadius="full">
            <Slider.Range bg={clipperTheme.accent} />
          </Slider.Track>
          <Slider.Thumb index={0} />
        </Slider.Control>
      </Slider.Root>
    </VStack>
  );
});
