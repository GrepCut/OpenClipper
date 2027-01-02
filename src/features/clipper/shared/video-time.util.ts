/**
 * Reports the video position on every animation frame while it plays, and once on each
 * pause or seek. Does not report the initial position. Returns the cleanup function.
 */
export function subscribeVideoTime(
  video: HTMLVideoElement,
  onTime: (timeSec: number) => void,
): () => void {
  let rafId: number | null = null;

  const sync = () => onTime(video.currentTime);
  const cancel = () => {
    if (rafId == null) return;
    cancelAnimationFrame(rafId);
    rafId = null;
  };
  const loop = () => {
    sync();
    // Loading a new source drops the pending `pause` event, so `stop` alone is not enough.
    rafId = video.paused || video.ended ? null : requestAnimationFrame(loop);
  };
  const start = () => {
    if (rafId == null) rafId = requestAnimationFrame(loop);
  };
  const stop = () => {
    cancel();
    sync();
  };

  video.addEventListener("play", start);
  video.addEventListener("pause", stop);
  video.addEventListener("ended", stop);
  video.addEventListener("seeking", sync);
  video.addEventListener("seeked", sync);
  if (!video.paused && !video.ended) start();

  return () => {
    video.removeEventListener("play", start);
    video.removeEventListener("pause", stop);
    video.removeEventListener("ended", stop);
    video.removeEventListener("seeking", sync);
    video.removeEventListener("seeked", sync);
    cancel();
  };
}
