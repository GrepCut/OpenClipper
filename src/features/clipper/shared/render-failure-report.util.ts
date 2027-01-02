import * as Sentry from "@sentry/react";
import type { ClipperQualityPreset, ClipperResolutionCap } from "../settings/settings.util";
import { errorMessageOf, isDiskFullError } from "./disk-full-error.util";

/** The part of the render that failed first. */
export type RenderFailureSource = "video" | "audio" | "decoder" | "finalize";

export interface RenderDiagnostics {
  stage?: "preflight" | "configure" | "encode" | "finalize";
  sourceKind?: "native-path" | "blob";
  sample?: { width: number; height: number };
  audio?: { sourceSampleRate: number; sourceChannels: number; outputSampleRate: number; outputChannels: number; mode: "copy" | "transcode" };
  source?: { codec: string | null; width: number; height: number };
  encoder?: VideoEncoderConfig;
}

export interface RenderFailureDetails extends RenderDiagnostics {
  clipIndex?: number | null;
  formatId?: string;
  quality?: ClipperQualityPreset;
  resolutionCap?: ClipperResolutionCap;
  requestedWidth?: number;
  requestedHeight?: number;
  failureSource?: RenderFailureSource;
  /** Video was encoded in software from the start. */
  softwareEncoder?: boolean;
  /** Set on a retry: the failure that made it necessary. */
  firstError?: string;
}

export type RenderRecovery = "software-decoder" | "software-encoder" | "range-rebuilt";

/** `Name: message` of an error. Codec errors carry no paths; do not pass file errors here. */
export function describeCodecError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** OS error code from a Tauri command failure, without the message: it contains the user's path. */
export function osErrorCodeOf(error: unknown): number | null {
  for (let current = error, depth = 0; current != null && depth < 5; depth++) {
    const match = /\(os error (\d+)\)/.exec(errorMessageOf(current));
    if (match) return Number(match[1]);
    current = current instanceof Error ? current.cause : null;
  }
  return null;
}

/** A failure the user never saw. Kept visible as one grouped warning per kind of recovery. */
export function reportRenderRecovery(
  recovery: RenderRecovery,
  details: RenderFailureDetails & { osErrorCode?: number | null } = {},
): void {
  try {
    Sentry.captureMessage("Render recovered", {
      level: "warning",
      fingerprint: ["render-recovered", recovery, details.failureSource ?? "unknown"],
      tags: {
        feature: "clipper-render",
        recovery,
        ...(details.failureSource ? { failure_source: details.failureSource } : {}),
      },
      contexts: { render: { recovery, ...details } },
    });
  } catch {
    // Telemetry must not interrupt a render that is otherwise succeeding.
  }
}

export type RenderFailureReporter = (
  error: unknown,
  details?: RenderFailureDetails,
  signal?: AbortSignal,
) => void;

/** One reporter per user attempt: formats report first, the UI catches the same error later. */
export function createRenderFailureReporter(
  operation: "batch" | "rerender",
  defaults: RenderFailureDetails = {},
): RenderFailureReporter {
  const reported = new Map<unknown, Set<string | undefined>>();

  return (error, details = {}, signal) => {
    if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) return;

    const context = { ...defaults, ...details };
    const formats = reported.get(error);
    // The outer handler has no format; its error was already captured by a format handler.
    if (formats && (!context.formatId || formats.has(context.formatId))) return;
    reported.set(error, (formats ?? new Set()).add(context.formatId));

    try {
      if (isDiskFullError(error)) {
        // Environment condition, not a bug: keep one grouped warning to track how often it happens.
        Sentry.captureMessage("Disk full", {
          level: "warning",
          fingerprint: ["disk-full", "clipper-render"],
          tags: { feature: "clipper-render", operation, disk_full: "true" },
          extra: { message: errorMessageOf(error) },
        });
        return;
      }
      Sentry.captureException(error instanceof Error ? error : new Error(String(error)), {
        // Distinguish identical encoder failures from simultaneous output formats.
        fingerprint: ["{{ default }}", "clipper-render", operation, context.formatId ?? "setup"],
        tags: {
          feature: "clipper-render",
          operation,
          ...(context.formatId ? { format: context.formatId } : {}),
          ...(context.failureSource ? { failure_source: context.failureSource } : {}),
        },
        contexts: { render: { operation, ...context, osErrorCode: osErrorCodeOf(error) } },
      });
    } catch {
      // Telemetry must not replace the render error or interrupt export cleanup.
    }
  };
}
