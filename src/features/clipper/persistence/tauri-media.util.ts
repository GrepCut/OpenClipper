import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../../shared/utils/platform.util";
import { getNativeFilePath } from "../platform/native-source.util";
import { clipperWarn } from "../shared/logger.util";

interface RegisteredMediaSource {
  url: string;
  resolvedPath?: string;
}

export interface ResolvedPlayableMediaSource {
  url: string;
  resolvedPath: string | null;
}

const registeredMediaUrls = new Map<string, string>();
const ownedObjectUrls = new Set<string>();

export const isAbsoluteNativePath = (path: string): boolean =>
  /^[A-Za-z]:[/\\]/.test(path) || path.startsWith("/");

export const saveFileBookmark = async (
  sourcePath: string | null | undefined,
): Promise<void> => {
  if (!sourcePath || !isTauri() || !isAbsoluteNativePath(sourcePath)) return;
  try {
    await invoke("save_file_bookmark", { path: sourcePath });
  } catch (error) {
    clipperWarn("media: could not save file bookmark", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

export const resolvePlayableMediaSource = async (
  sourcePath: string | null | undefined,
  fallbackUrl?: string,
): Promise<ResolvedPlayableMediaSource> => {
  if (!sourcePath || !isTauri() || !isAbsoluteNativePath(sourcePath)) {
    return { url: fallbackUrl ?? "", resolvedPath: sourcePath ?? null };
  }

  try {
    const result = await invoke<RegisteredMediaSource>("register_media_source", {
      path: sourcePath,
    });
    const resolvedPath = result.resolvedPath || sourcePath;
    registeredMediaUrls.set(sourcePath, result.url);
    registeredMediaUrls.set(resolvedPath, result.url);
    return { url: result.url, resolvedPath };
  } catch (error) {
    if (/Cannot resolve media path|Media path is not a file|Media file is inaccessible/i.test(String(error))) {
      throw new Error("Source video is missing or inaccessible. Restore the file to its original location, then reopen the project. Your prepared clips and transcript are preserved.", { cause: error });
    }
    const cached = registeredMediaUrls.get(sourcePath);
    if (cached) return { url: cached, resolvedPath: sourcePath };
    return { url: fallbackUrl ?? convertFileSrc(sourcePath), resolvedPath: sourcePath };
  }
};

export const resolvePlayableMediaUrl = async (
  sourcePath: string | null | undefined,
  fallbackUrl?: string,
): Promise<string> => {
  const { url } = await resolvePlayableMediaSource(sourcePath, fallbackUrl);
  return url;
};

export const resolveFilePlayableUrl = async (file: File): Promise<string> => {
  const filePath = getNativeFilePath(file);
  if (filePath && isTauri()) {
    return resolvePlayableMediaUrl(filePath);
  }
  const url = URL.createObjectURL(file);
  ownedObjectUrls.add(url);
  return url;
};

export const releasePlayableMediaUrl = (url: string | null | undefined): void => {
  if (!url || !ownedObjectUrls.delete(url)) return;
  URL.revokeObjectURL(url);
};
