let aacEncoderReady: Promise<void> | null = null;

/**
 * Registers the WASM AAC encoder. Mediabunny then prefers it over the native one for the rest
 * of the app session, so call this only when native AAC is missing or has failed.
 */
export function ensureSoftwareAacEncoder(): Promise<void> {
  aacEncoderReady ??= (async () => {
    const { registerAacEncoder } = await import("@mediabunny/aac-encoder");
    registerAacEncoder();
  })().catch((error: unknown) => {
    aacEncoderReady = null;
    throw error;
  });
  return aacEncoderReady;
}
