import { useAuthStore } from "../stores/use-auth-store.store";
import type { AuthState } from "../types/auth.types";

export type AccountState = "checking" | "guest" | "authenticated";

export class AccountRequiredError extends Error {
  readonly code = "ACCOUNT_REQUIRED";

  constructor(message = "Log in to use this account feature.") {
    super(message);
    this.name = "AccountRequiredError";
  }
}

export function accountState(): AccountState {
  const { hasTriedInit, isLoading, isLoggingOut, user, isAuthenticated } =
    useAuthStore.getState();
  if (!hasTriedInit || isLoading || isLoggingOut) return "checking";
  return user && isAuthenticated ? "authenticated" : "guest";
}

/** Id of the account that can reach the API; null for guests and offline sessions. */
export function selectOnlineUserId({
  user,
  token,
  isAuthenticated,
  sessionMode,
}: AuthState): string | null {
  return user && token && isAuthenticated && sessionMode === "online" ? user.id : null;
}

export function hasOnlineAccountAccess(): boolean {
  return selectOnlineUserId(useAuthStore.getState()) !== null;
}

export function requireOnlineAccount(): void {
  if (!hasOnlineAccountAccess()) throw new AccountRequiredError();
}
