import { isTauri } from "./platform.util";

export const AUTH_SESSION_KEY = "openclipper_has_session";
export const DESKTOP_REFRESH_TOKEN_KEY = "openclipper_desktop_refresh_token";
export const DESKTOP_DEEP_LINK_SCHEME = "openclipper";
/** Route of the link that the web checkout opens after a payment; it refreshes the plan and never navigates. */
export const DESKTOP_BILLING_UPDATED_ROUTE = "/billing/updated";
/** Route of the link that only brings the app back to the front. */
export const DESKTOP_BILLING_RETURN_ROUTE = "/billing/return";
const DESKTOP_HANDLED_LINK_PREFIX = "openclipper_desktop_link_handled:";
const DESKTOP_EXCHANGED_TICKET_PREFIX = "openclipper_desktop_ticket_exchanged:";

type DeepLinkHandler = (urls: string[]) => void;

const getTauriGlobal = (): any =>
  (window as any).__TAURI__ ?? (window as any).__TAURI_INTERNALS__ ?? null;

const getDeepLinkApi = () => getTauriGlobal()?.deepLink ?? null;

const getOpenerApi = () => getTauriGlobal()?.opener ?? null;

export const getDesktopRefreshToken = (): string | null =>
  localStorage.getItem(DESKTOP_REFRESH_TOKEN_KEY);

export const setDesktopRefreshToken = (
  refreshToken: string | null | undefined,
): void => {
  if (!refreshToken) {
    localStorage.removeItem(DESKTOP_REFRESH_TOKEN_KEY);
    return;
  }

  localStorage.setItem(DESKTOP_REFRESH_TOKEN_KEY, refreshToken);
};

export const clearDesktopRefreshToken = (): void => {
  localStorage.removeItem(DESKTOP_REFRESH_TOKEN_KEY);
};

export const hasDesktopTicketBeenExchanged = (ticket: string): boolean => {
  return sessionStorage.getItem(`${DESKTOP_EXCHANGED_TICKET_PREFIX}${ticket}`) === "true";
};

export const markDesktopTicketAsExchanged = (ticket: string): void => {
  sessionStorage.setItem(`${DESKTOP_EXCHANGED_TICKET_PREFIX}${ticket}`, "true");
};

/** True only for the first caller, also after the window reloads and the system replays the link. */
export const claimDesktopDeepLink = (url: string): boolean => {
  const key = `${DESKTOP_HANDLED_LINK_PREFIX}${url}`;
  if (sessionStorage.getItem(key) === "true") return false;
  sessionStorage.setItem(key, "true");
  return true;
};

export const isDesktopAuthSessionAvailable = (): boolean =>
  isTauri() && !!getDesktopRefreshToken();

export const openExternalAuthUrl = async (url: string): Promise<void> => {
  if (isTauri()) {
    const opener = getOpenerApi();
    if (typeof opener?.openUrl === "function") {
      await opener.openUrl(url);
      return;
    }

    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }

  window.location.assign(url);
};

export const getCurrentDesktopDeepLinks = async (): Promise<string[]> => {
  if (!isTauri()) {
    return [];
  }

  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const urls = await invoke<string[] | null>("plugin:deep-link|get_current");
    if (Array.isArray(urls)) {
      return urls;
    }
  } catch (error) {
    console.warn("[desktop-auth] plugin:deep-link|get_current failed, trying global API", error);
  }

  const deepLink = getDeepLinkApi();
  if (typeof deepLink?.getCurrent !== "function") {
    return [];
  }

  const urls = await deepLink.getCurrent();
  return Array.isArray(urls) ? urls : [];
};

export const listenToDesktopDeepLinks = async (
  handler: DeepLinkHandler,
): Promise<() => void> => {
  if (!isTauri()) {
    return () => {};
  }

  try {
    const { listen } = await import("@tauri-apps/api/event");
    return await listen<string[]>("deep-link://new-url", (event) => {
      if (Array.isArray(event.payload) && event.payload.length > 0) {
        handler(event.payload);
      }
    });
  } catch (error) {
    console.warn("[desktop-auth] deep-link://new-url listener failed, trying global API", error);
  }

  const deepLink = getDeepLinkApi();
  if (typeof deepLink?.onOpenUrl !== "function") {
    return () => {};
  }

  const unlisten = await deepLink.onOpenUrl((urls: string[]) => {
    if (Array.isArray(urls) && urls.length > 0) {
      handler(urls);
    }
  });

  return typeof unlisten === "function" ? unlisten : () => {};
};

export const parseDesktopDeepLink = (
  rawUrl: string,
): { route: string; search: string } | null => {
  try {
    const url = new URL(rawUrl);
    if (url.protocol.toLowerCase() !== `${DESKTOP_DEEP_LINK_SCHEME}:`) {
      return null;
    }

    const route = `/${url.hostname}${url.pathname}`.replace(/\/{2,}/g, "/");
    if (
      !route.startsWith("/oauth/") &&
      route !== DESKTOP_BILLING_UPDATED_ROUTE &&
      route !== DESKTOP_BILLING_RETURN_ROUTE
    ) {
      return null;
    }

    return {
      route,
      search: url.search,
    };
  } catch {
    return null;
  }
};
