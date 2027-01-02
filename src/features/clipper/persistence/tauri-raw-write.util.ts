import { invoke } from "@tauri-apps/api/core";
import type { StreamTargetChunk } from "mediabunny";
import { clipperPerf } from "../shared/logger.util";

type RawPositionalWriteCommand =
  | "write_clipper_export_file_bytes_at"
  | "write_clipper_project_data_bytes_at";

/**
 * Streams mediabunny output chunks to a Tauri positional-write command as a raw IPC body.
 * Passing bytes inside an args object makes Tauri JSON-encode them as a number array
 * (~2.7 s of main-thread JS per 16 MiB chunk), which stalls a render running on the same thread.
 */
export function createTauriRawPositionalWritable(
  command: RawPositionalWriteCommand,
  projectId: string,
  fileName: string,
): WritableStream<StreamTargetChunk> {
  return createStoppableTauriWritable(command, projectId, fileName).writable;
}

/** Same stream plus `stop()`: refuses further writes and waits for the one in flight. */
export function createStoppableTauriWritable(
  command: RawPositionalWriteCommand,
  projectId: string,
  fileName: string,
): { writable: WritableStream<StreamTargetChunk>; stop: () => Promise<void> } {
  let stopped = false;
  let inFlight: Promise<unknown> = Promise.resolve();
  let writeMs = 0;
  let bytes = 0;
  const writable = new WritableStream<StreamTargetChunk>({
    async write(chunk) {
      if (chunk.data.length === 0) return;
      if (stopped) throw new DOMException("The output file was discarded.", "AbortError");
      const startedAt = performance.now();
      const write = invoke(command, chunk.data, {
        headers: {
          "x-clipper-project-id": encodeURIComponent(projectId),
          "x-clipper-file-name": encodeURIComponent(fileName),
          "x-clipper-position": String(chunk.position),
        },
      });
      inFlight = write.catch(() => {});
      await write;
      writeMs += performance.now() - startedAt;
      bytes += chunk.data.length;
    },
    close() {
      clipperPerf("disk write", { fileName, bytes, writeMs: Math.round(writeMs) });
    },
  });
  return {
    writable,
    async stop() {
      stopped = true;
      await inFlight;
    },
  };
}
