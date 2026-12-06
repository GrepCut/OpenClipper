import { v4 as uuidv4 } from "uuid";
import { projectsService } from "../../../services/projects.service";
import type { Project } from "../../../services/projects.service";
import { isTauri } from "../../../shared/utils/platform.util";
import { readVideoDisplayDimensions } from "../lib/media/video-display-dims.util";
import { getPreciseVideoDuration } from "../lib/media/get-precise-video-duration.util";
import {
  isAbsoluteNativePath,
  resolvePlayableMediaSource,
  resolvePlayableMediaUrl,
} from "./tauri-media.util";
import {
  promptLocalMediaSourceAsFile,
  rememberLocalMediaSource,
  resolveCachedLocalMediaSourceAsFile,
} from "./local-source.util";
import {
  readClipperTrimmedSegment,
  type ClipperRestoredTrimmedSegment,
} from "./project-data-files.util";
import { pathBackedFile } from "../platform/native-source.util";
import {
  createClipperMediaFile,
  getInMemorySourceFile,
  registerInMemorySourceFile,
  registerProjectDirectory,
} from "./project-sync.util";
import type { ClipperMediaFile } from "./persistence.types";
import { StorageLocation } from "./persistence.types";
import { clipperLog, clipperTimer, formatBytes } from "../shared/logger.util";
import {
  createDefaultClipperMetadata,
  createDefaultClipperProjectSettings,
  clipperMetadataToRecord,
} from "./project-metadata.util";
import { saveClipperProjectSettings } from "./clipper-db-api.util";
import { getNativeFilePath } from "../platform/native-source.util";
import { projectStateService } from "../../../services/project-state.service";
import type { TimelineMediaFile } from "../../../services/project-state.service";
import { registerClipperSourceMediaOnBackend } from "./register-source-media.util";

export interface CreateClipperProjectInput {
  name: string;
  description?: string;
  localDirectory?: FileSystemDirectoryHandle | null;
  token: string;
}

export interface SyncClipperSourceVideoOptions {
  mediaFileId: string;
  playableUrl: string;
  onRegister: () => void;
  onProgress?: (ratio: number) => void;
  signal: AbortSignal;
}

export async function createClipperProject(
  input: CreateClipperProjectInput,
): Promise<Project> {
  const project = await projectsService.create({
    name: input.name.trim(),
    description: input.description?.trim() || "GrepCut Clipper project",
    projectType: "clipper",
    storageLocation: StorageLocation.LOCAL,
    localDirectoryPath: input.localDirectory?.name,
    width: 1920,
    height: 1080,
    fps: 30,
    metadata: clipperMetadataToRecord(createDefaultClipperMetadata()),
  });

  if (input.localDirectory) {
    await registerProjectDirectory(project.id, input.localDirectory);
  }

  void saveClipperProjectSettings(project.id, createDefaultClipperProjectSettings()).catch(() => {});

  return project;
}

export async function initClipperProjectSync(
  _project: Project,
  _token: string,
): Promise<void> {
  // ponytail: slim Tauri app — no editor sync service to initialize.
}

export async function syncClipperSourceVideo(
  project: Project,
  file: File,
  token: string,
  options: SyncClipperSourceVideoOptions,
): Promise<ClipperMediaFile> {
  const report = (ratio: number) => {
    options.onProgress?.(Math.max(0, Math.min(1, ratio)));
  };

  clipperLog("sync source: begin", {
    fileName: file.name,
    fileSize: formatBytes(file.size),
    projectId: project.id,
  });

  report(0.02);
  await initClipperProjectSync(project, token);
  report(0.15);

  const nativePath = getNativeFilePath(file);
  const useNativeReference = isTauri() && !!nativePath && isAbsoluteNativePath(nativePath);
  const { playableUrl, mediaFileId } = options;

  const endDurationProbe = clipperTimer("sync source: probe duration");
  const durationPromise = getPreciseVideoDuration(file, playableUrl).then((duration) => {
    endDurationProbe();
    return duration;
  });

  const endDimsProbe = clipperTimer("sync source: probe dimensions");
  const dimensionsPromise = (useNativeReference
    ? new Promise<{ width: number; height: number }>((resolve, reject) => {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.onloadedmetadata = () =>
          resolve({ width: video.videoWidth, height: video.videoHeight });
        video.onerror = () => reject(new Error("Could not read native video dimensions."));
        video.src = playableUrl;
      })
    : readVideoDisplayDimensions(file)
  ).then((dimensions) => {
    endDimsProbe();
    return dimensions;
  });

  const [duration, dimensions] = await Promise.all([durationPromise, dimensionsPromise]);
  options.signal.throwIfAborted();
  report(0.25);

  const mediaFile = createClipperMediaFile({
    id: mediaFileId,
    file,
    duration,
    width: dimensions.width,
    height: dimensions.height,
    nativePath: useNativeReference ? nativePath : null,
  });

  const endBackendRegister = clipperTimer("sync source: register on backend");
  options.onRegister();
  await registerClipperSourceMediaOnBackend(project.id, token, mediaFile, file);
  endBackendRegister();
  report(1);
  return mediaFile;
}

export function cacheClipperSourceVideo(mediaFile: ClipperMediaFile, file: File): void {
  if (mediaFile.sourcePath) {
    void rememberLocalMediaSource(mediaFile.id, file.name, mediaFile.sourcePath).catch((error) =>
      clipperLog("sync source: could not cache native source", { error }),
    );
  } else {
    registerInMemorySourceFile(mediaFile.id, file);
  }
}

async function tryResolveTauriSourcePath(
  path: string,
): Promise<{ url: string; resolvedPath: string } | null> {
  try {
    const { url, resolvedPath } = await resolvePlayableMediaSource(path);
    return { url, resolvedPath: resolvedPath ?? path };
  } catch (error) {
    if (/missing|inaccessible|Cannot resolve media path|Media path is not a file/i.test(String(error))) {
      return null;
    }
    throw error;
  }
}

interface ResolvedClipperSource {
  file: File;
  sourceUrl?: string;
  restoredTrimmedSegment?: ClipperRestoredTrimmedSegment | null;
}

async function resolveClipperSourceFile(
  projectId: string,
  mediaFile: ClipperMediaFile,
  options: LoadClipperSourceMediaFileOptions,
): Promise<ResolvedClipperSource | null> {
  const { onPhase, trimmedFallbackRange } = options;
  const sourceNativePath = mediaFile.sourcePath ?? null;

  if (isTauri() && sourceNativePath && isAbsoluteNativePath(sourceNativePath)) {
    await onPhase?.("Locating source video", "Checking saved source path");
    const readable = await tryResolveTauriSourcePath(sourceNativePath);
    if (readable) {
      if (readable.resolvedPath !== sourceNativePath) {
        void rememberLocalMediaSource(mediaFile.id, mediaFile.name, readable.resolvedPath).catch(
          () => {},
        );
      }
      return {
        file: pathBackedFile(readable.resolvedPath, mediaFile.name),
        sourceUrl: readable.url,
      };
    }
  }

  const inMemory = getInMemorySourceFile(mediaFile.id);
  if (inMemory) return { file: inMemory };

  if (isTauri()) {
    await onPhase?.("Locating source video", "Checking local media cache");
    const cached = await resolveCachedLocalMediaSourceAsFile({
      id: mediaFile.id,
      name: mediaFile.name,
    });
    if (cached) return { file: cached };

    if (trimmedFallbackRange) {
      await onPhase?.("Locating source video", "Restoring saved clip segment from project data");
      const trimmed = await readClipperTrimmedSegment(
        projectId,
        trimmedFallbackRange.clipStart,
        trimmedFallbackRange.clipEnd,
      );
      if (trimmed) {
        clipperLog("sync source: restored from project trimmed segment (original unavailable)", {
          projectId,
          mediaFileId: mediaFile.id,
        });
        return {
          file: trimmed.file,
          sourceUrl: trimmed.videoUrl,
          restoredTrimmedSegment: trimmed,
        };
      }
    }

    await onPhase?.("Locating source video", "Prompting for source video file");
    const prompted = await promptLocalMediaSourceAsFile({
      id: mediaFile.id,
      name: mediaFile.name,
    });
    if (prompted) return { file: prompted };
  }

  return null;
}

function timelineMediaFileToClipperMediaFile(dbFile: TimelineMediaFile): ClipperMediaFile {
  const metadata = dbFile.metadata ?? {};
  const sourceNativePath =
    typeof metadata.sourceNativePath === "string" ? metadata.sourceNativePath : null;

  return {
    id: dbFile.id,
    name: dbFile.name,
    relativePath: dbFile.relativePath ?? dbFile.name,
    duration: dbFile.duration ?? 0,
    width: dbFile.width ?? 1920,
    height: dbFile.height ?? 1080,
    sourcePath: sourceNativePath,
    fileType: "video",
  };
}

function clipperMediaFileFromProjectMetadata(
  mediaFileId: string,
  metadata: Record<string, unknown> | undefined,
): ClipperMediaFile {
  return {
    id: mediaFileId,
    name:
      typeof metadata?.sourceFileName === "string"
        ? metadata.sourceFileName
        : "source.mp4",
    relativePath:
      typeof metadata?.sourceFileName === "string"
        ? metadata.sourceFileName
        : "source.mp4",
    duration: typeof metadata?.sourceDuration === "number" ? metadata.sourceDuration : 0,
    width: typeof metadata?.sourceWidth === "number" ? metadata.sourceWidth : 1920,
    height: typeof metadata?.sourceHeight === "number" ? metadata.sourceHeight : 1080,
    sourcePath:
      typeof metadata?.sourceNativePath === "string" ? metadata.sourceNativePath : null,
    fileType: "video",
  };
}

export interface LoadClipperSourceMediaFileOptions {
  onDownloadProgress?: (progress: { ratio: number; fileName?: string }) => void;
  onPhase?: (message: string, detail?: string) => void | Promise<void>;
  /** Confirmed range that already has a persisted `clip-trimmed.mp4` we can restore from when the original file is unavailable. */
  trimmedFallbackRange?: { clipStart: number; clipEnd: number } | null;
}

export async function loadClipperSourceMediaFile(
  project: Project,
  token: string,
  sourceMediaFileId: string | null,
  options: LoadClipperSourceMediaFileOptions = {},
): Promise<{
  mediaFile: ClipperMediaFile;
  file: File;
  sourceUrl: string;
  restoredTrimmedSegment?: ClipperRestoredTrimmedSegment | null;
} | null> {
  const metadata = project.metadata as Record<string, unknown> | undefined;
  let mediaFileId =
    sourceMediaFileId ??
    (typeof metadata?.sourceMediaFileId === "string" ? metadata.sourceMediaFileId : null);

  await options.onPhase?.("Locating source video", "Loading project sync state from server");
  let mediaFile: ClipperMediaFile | null = null;

  try {
    const state = await projectStateService.loadState(project.id);
    const dbMediaFile =
      (mediaFileId
        ? state.mediaFiles.find((mf) => mf.id === mediaFileId)
        : null) ??
      state.mediaFiles[0] ??
      null;
    if (dbMediaFile) {
      mediaFile = timelineMediaFileToClipperMediaFile(dbMediaFile);
      mediaFileId = mediaFile.id;
    }
  } catch (error) {
    clipperLog("sync source: backend state load failed, using project metadata fallback", {
      mediaFileId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (!mediaFile) {
    if (!mediaFileId) return null;
    await options.onPhase?.("Locating source video", "Reading project metadata");
    mediaFile = clipperMediaFileFromProjectMetadata(mediaFileId, metadata);
  }

  const resolved = await resolveClipperSourceFile(project.id, mediaFile, options);
  if (!resolved) return null;

  await options.onPhase?.("Locating source video", "Registering playable media URL");
  const filePath = getNativeFilePath(resolved.file) ?? mediaFile.sourcePath ?? null;
  if (filePath && filePath !== mediaFile.sourcePath && !resolved.restoredTrimmedSegment) {
    mediaFile = { ...mediaFile, sourcePath: filePath };
  }
  const sourceUrl =
    resolved.sourceUrl ??
    (filePath ? await resolvePlayableMediaUrl(filePath) : URL.createObjectURL(resolved.file));

  clipperLog("sync source: loaded clipper source", {
    mediaFileId: mediaFile.id,
    pathBacked: !!filePath,
    fileName: mediaFile.name,
    restoredFromTrimmedSegment: !!resolved.restoredTrimmedSegment,
  });

  return {
    mediaFile,
    file: resolved.file,
    sourceUrl,
    restoredTrimmedSegment: resolved.restoredTrimmedSegment ?? null,
  };
}
