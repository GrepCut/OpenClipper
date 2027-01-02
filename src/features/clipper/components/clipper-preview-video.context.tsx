import { createContext, useContext, type RefObject } from "react";

const ClipperPreviewVideoContext = createContext<RefObject<HTMLVideoElement | null> | null>(null);

export const ClipperPreviewVideoProvider = ClipperPreviewVideoContext.Provider;

/** The preview's video element ref, or null outside the clip preview. */
export function useClipperPreviewVideo(): RefObject<HTMLVideoElement | null> | null {
  return useContext(ClipperPreviewVideoContext);
}
