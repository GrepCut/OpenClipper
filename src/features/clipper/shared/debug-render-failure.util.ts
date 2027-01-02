export type DebugRenderFailure = "decoder" | "encoder" | "finalize";

/**
 * Dev builds only: `localStorage.setItem("oc_debug_fail", "decoder" | "encoder" | "finalize")`
 * simulates a codec failure, since real driver failures cannot be reproduced on demand.
 */
export function debugRenderFailure(): DebugRenderFailure | null {
  if (!import.meta.env.DEV) return null;
  const value = globalThis.localStorage?.getItem("oc_debug_fail");
  return value === "decoder" || value === "encoder" || value === "finalize" ? value : null;
}
