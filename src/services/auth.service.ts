import {
  apiClient,
  API_BASE_URL,
  AUTH_REQUEST_TIMEOUT_MS,
  type ApiRequestConfig,
} from "../shared/utils/api-client.util";
import type { User } from "../shared/types/auth.types";
export * from "./types/auth.types";
import type { LoginResponse } from "./types/auth.types";
import { getAuthClient } from "../shared/utils/auth-client.util";
import { openExternalAuthUrl } from "../shared/utils/desktop-auth.util";

const APPLE_VERIFIER_STORAGE_KEY = "openclipper_apple_login_verifier";
const APPLE_VERIFIER_TTL_MS = 16 * 60 * 1000;
const publicAuthRequest = {
  _skipAuthRefresh: true,
  timeout: AUTH_REQUEST_TIMEOUT_MS,
} satisfies ApiRequestConfig;

export const authService = {
  logout: (options?: { disconnectGoogleDrive?: boolean }) =>
    apiClient
      .post<void>("/auth/logout", {}, { params: options })
      .then((res) => res.data),
  status: () =>
    apiClient
      .get<User>("/auth/status", { timeout: AUTH_REQUEST_TIMEOUT_MS })
      .then((res) => res.data),
  exchangeDesktopTicket: (ticket: string, verifier?: string) =>
    apiClient
      .post<LoginResponse>(
        "/auth/desktop/exchange",
        { ticket, verifier },
        { _skipAuthRefresh: true } as ApiRequestConfig,
      )
      .then((res) => res.data as LoginResponse),
  beginGoogleLogin: async (intentToken?: string) => {
    let url = `${API_BASE_URL}/auth/google/login?client=${getAuthClient()}`;
    
    if (intentToken) {
      url += `&intent=${intentToken}`;
    }
    
    await openExternalAuthUrl(url);
  },
  async appleSignInEnabled(signal: AbortSignal): Promise<boolean> {
    const response = await apiClient.get<{ enabled: boolean }>(
      "/auth/apple/status",
      { ...publicAuthRequest, signal },
    );
    return response.data.enabled === true;
  },
  async beginAppleLogin(): Promise<void> {
    const { data: { challenge, verifier } } = await apiClient.post<{
      challenge: string;
      verifier: string;
    }>("/auth/apple/prepare", undefined, publicAuthRequest);
    const attempt = `${Date.now() + APPLE_VERIFIER_TTL_MS}:${verifier}`;
    localStorage.setItem(APPLE_VERIFIER_STORAGE_KEY, attempt);
    try {
      const params = new URLSearchParams({ challenge });
      await openExternalAuthUrl(`${API_BASE_URL}/auth/apple/login?${params}`);
    } catch (error) {
      if (localStorage.getItem(APPLE_VERIFIER_STORAGE_KEY) === attempt) {
        localStorage.removeItem(APPLE_VERIFIER_STORAGE_KEY);
      }
      throw error;
    }
  },
  getAppleVerifier(): string | undefined {
    const [expires, verifier] = (localStorage.getItem(APPLE_VERIFIER_STORAGE_KEY) ?? "").split(":");
    if (Number(expires) > Date.now() && /^[0-9a-f]{64}$/.test(verifier ?? "")) return verifier;
    localStorage.removeItem(APPLE_VERIFIER_STORAGE_KEY);
    return undefined;
  },
  clearAppleVerifier(verifier: string): void {
    if (authService.getAppleVerifier() === verifier) {
      localStorage.removeItem(APPLE_VERIFIER_STORAGE_KEY);
    }
  },
};
