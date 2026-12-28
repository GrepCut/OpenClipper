const AUTH_RETURN_PATH_KEY = "open-clipper-auth-return-path";

export function isSafeInternalReturnPath(value: string | null | undefined): value is string {
  return Boolean(
    value &&
      value.startsWith("/") &&
      !value.startsWith("//") &&
      !value.includes("\\") &&
      !value.toLowerCase().includes("javascript:"),
  );
}

/** The finished render lives only in memory, so the way back leads to the saved exports. */
function toRestorablePath(path: string): string {
  return path.replace(/^(\/clipper\/[^/?#]+)\/rendering(?=[/?#]|$).*$/, "$1/exports");
}

export function rememberAuthReturnPath(path: string): void {
  if (isSafeInternalReturnPath(path)) {
    sessionStorage.setItem(AUTH_RETURN_PATH_KEY, toRestorablePath(path));
  }
}

export function peekAuthReturnPath(fallback = "/clipper"): string {
  const stored = sessionStorage.getItem(AUTH_RETURN_PATH_KEY);
  return isSafeInternalReturnPath(stored) ? stored : fallback;
}

export function consumeAuthReturnPath(fallback = "/clipper"): string {
  const path = peekAuthReturnPath(fallback);
  sessionStorage.removeItem(AUTH_RETURN_PATH_KEY);
  return path;
}
