import type { SocialPublishablePlatform } from "../../../services/social-auth.service";
import { isTauri } from "../../../shared/utils/platform.util";
import {
  upsertClipperExportPublish,
  type ClipperExportPublishRecord,
} from "../persistence/clipper-export-db-api.util";
import { fetchPublishJobStatus, isPublishJobFinished } from "../../../services/poll-publish-job.util";
import { clipperError } from "./logger.util";

export function sanitizeSocialWatchUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  if (url.includes("v_pub_")) return undefined;
  return url;
}

export function normalizePublishStatus(
  status: string,
  watchUrl?: string,
): ClipperExportPublishRecord["status"] {
  if (status === "failed") return "failed";
  if (status === "succeeded" || status === "published" || Boolean(sanitizeSocialWatchUrl(watchUrl))) {
    return "succeeded";
  }
  return "pending";
}

export function buildClipperExportPublishRecord(input: {
  exportId: string;
  platform: SocialPublishablePlatform;
  status: ClipperExportPublishRecord["status"];
  jobId?: string;
  watchUrl?: string;
  externalId?: string;
  errorMessage?: string;
}): ClipperExportPublishRecord {
  const now = new Date().toISOString();
  return {
    id: input.jobId ?? `${input.exportId}:${input.platform}`,
    exportId: input.exportId,
    platform: input.platform,
    status: input.status,
    jobId: input.jobId,
    watchUrl: sanitizeSocialWatchUrl(input.watchUrl),
    externalId: input.externalId,
    errorMessage: input.errorMessage,
    publishedAt: input.status === "succeeded" ? now : undefined,
    createdAt: now,
    updatedAt: now,
  };
}

export async function persistPublishRecord(
  input: Parameters<typeof buildClipperExportPublishRecord>[0],
  onComplete?: (record: ClipperExportPublishRecord) => void,
): Promise<void> {
  onComplete?.(buildClipperExportPublishRecord(input));
  if (!isTauri()) return;
  try {
    const record = await upsertClipperExportPublish({
      exportId: input.exportId,
      platform: input.platform,
      status: input.status,
      jobId: input.jobId,
      watchUrl: sanitizeSocialWatchUrl(input.watchUrl),
      externalId: input.externalId,
      errorMessage: input.errorMessage,
    });
    onComplete?.(record);
  } catch (error) {
    clipperError("publish: persist record failed", error);
  }
}

/** Closes a pending record when the server has already finished its job. */
export async function settlePendingPublish(
  record: ClipperExportPublishRecord,
  onComplete: (record: ClipperExportPublishRecord) => void,
): Promise<void> {
  if (record.status !== "pending" || !record.jobId) return;
  const job = await fetchPublishJobStatus(record.jobId);
  if (!isPublishJobFinished(job)) return;
  await persistPublishRecord(
    {
      exportId: record.exportId,
      platform: record.platform as SocialPublishablePlatform,
      status: normalizePublishStatus(job.status, job.watchUrl ?? undefined),
      jobId: job.id,
      watchUrl: job.watchUrl ?? undefined,
      externalId: job.externalId ?? undefined,
      errorMessage: job.error ?? undefined,
    },
    onComplete,
  );
}

export function publishErrorMessage(error: unknown, fallback: string): string {
  return (
    (error as { response?: { data?: { message?: string } } })?.response?.data?.message
    || (error instanceof Error ? error.message : fallback)
  );
}

/**
 * The backend rejected a duplicate publish of this export (Redis init lock plus
 * a unique index over active jobs). Nothing failed: a job is already running or
 * the clip is already live, so the local record must not be marked failed.
 */
export function isDuplicatePublishConflict(error: unknown): boolean {
  return (error as { response?: { status?: number } })?.response?.status === 409;
}

interface ConflictingPublishJob {
  jobId?: string;
  watchUrl?: string;
  externalId?: string;
}

/** Job that blocks the duplicate. Empty when the server has not created it yet. */
export function conflictingPublishJob(error: unknown): ConflictingPublishJob {
  const data = (error as { response?: { data?: Record<keyof ConflictingPublishJob, string | null> } })
    ?.response?.data;
  return {
    jobId: data?.jobId ?? undefined,
    watchUrl: data?.watchUrl ?? undefined,
    externalId: data?.externalId ?? undefined,
  };
}

/** Distinguishes "already live" from "still uploading" inside a 409. */
export function isAlreadyPublishedConflict(message: string): boolean {
  return /already published/i.test(message);
}

export function isYoutubeReauthRequired(error: unknown, message: string): boolean {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status === 401 || /authorization expired|connect youtube again/i.test(message);
}
