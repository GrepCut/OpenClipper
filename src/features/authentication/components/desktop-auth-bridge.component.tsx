import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  claimDesktopDeepLink,
  DESKTOP_BILLING_UPDATED_ROUTE,
  getCurrentDesktopDeepLinks,
  listenToDesktopDeepLinks,
  parseDesktopDeepLink,
} from "../../../shared/utils/desktop-auth.util";
import { useCheckoutStore } from "../../subscription/checkout.store";
import { isTauri } from "../../../shared/utils/platform.util";

const handledDeepLinks = new Set<string>();

const navigateToDeepLink = (
  urls: string[],
  navigate: ReturnType<typeof useNavigate>,
  currentPathWithSearch: string,
) => {
  for (const url of urls) {
    if (handledDeepLinks.has(url)) {
      continue;
    }

    const parsed = parseDesktopDeepLink(url);
    if (!parsed) {
      continue;
    }

    if (parsed.route.startsWith("/billing/")) {
      handledDeepLinks.add(url);
      if (parsed.route === DESKTOP_BILLING_UPDATED_ROUTE && claimDesktopDeepLink(url)) {
        useCheckoutStore.getState().confirm(new URLSearchParams(parsed.search).get("txn"));
      }
      continue;
    }

    const target = `${parsed.route}${parsed.search}`;
    handledDeepLinks.add(url);

    if (target === currentPathWithSearch) {
      return;
    }

    navigate(target, { replace: true });
    return;
  }
};

export function DesktopAuthBridge() {
  const navigate = useNavigate();
  const location = useLocation();
  const currentPathRef = useRef(`${location.pathname}${location.search}`);

  useEffect(() => {
    currentPathRef.current = `${location.pathname}${location.search}`;
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    void getCurrentDesktopDeepLinks().then((urls) => {
      if (urls.length > 0) {
        navigateToDeepLink(urls, navigate, currentPathRef.current);
      }
    });
  }, [location.pathname, location.search, navigate]);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    let cancelled = false;
    let dispose = () => {};
    void listenToDesktopDeepLinks((urls) => {
      navigateToDeepLink(urls, navigate, currentPathRef.current);
    }).then((unlisten) => {
      if (cancelled) {
        unlisten();
        return;
      }
      dispose = unlisten;
    });

    return () => {
      cancelled = true;
      dispose();
    };
  }, [navigate]);

  return null;
}
