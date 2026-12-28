import axios from "axios";
import { apiClient } from "../shared/utils/api-client.util";
import type { SocialPublishJobStatusResponse } from "./types/social-auth.types";

const DEFAULT_POLL_ATTEMPTS = 40;
const DEFAULT_POLL_INTERVAL_MS = 3_000;

export async function fetchPublishJobStatus(
  jobId: string,
): Promise<SocialPublishJobStatusResponse> {
  const response = await apiClient.get<SocialPublishJobStatusResponse>(`/social/publish/${jobId}`);
  return response.data;
}

export function isPublishJobFinished(job: SocialPublishJobStatusResponse): boolean {
  return job.status === "published" || job.status === "failed";
}

/** The request failed, which says nothing about the job: the server may still finish it. */
function isTemporaryRequestError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const status = error.response?.status;
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

/** Asks for the job until it ends or attempts run out. A dropped connection does not stop it. */
export async function pollPublishJob(
  jobId: string,
  {
    maxAttempts = DEFAULT_POLL_ATTEMPTS,
    intervalMs = DEFAULT_POLL_INTERVAL_MS,
  }: { maxAttempts?: number; intervalMs?: number } = {},
): Promise<SocialPublishJobStatusResponse> {
  let last: SocialPublishJobStatusResponse | undefined;
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxAttempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, intervalMs));
    try {
      last = await fetchPublishJobStatus(jobId);
      if (isPublishJobFinished(last)) return last;
    } catch (error) {
      if (!isTemporaryRequestError(error)) throw error;
      lastError = error;
    }
  }
  if (!last) throw lastError;
  return last;
}
