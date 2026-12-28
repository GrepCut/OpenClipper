import { useEffect } from "react";
import type { SubscriptionInfo } from "../../services/types/payments.types";
import { selectOnlineUserId } from "../../shared/auth/account-access.util";
import { useAuthStore } from "../../shared/stores/use-auth-store.store";
import { useSubscriptionStore } from "./subscription.store";

/** Plan of the signed-in account; null for guests, offline sessions and until it has been read. */
export function useCurrentPlan(): SubscriptionInfo | null {
  const userId = useAuthStore(selectOnlineUserId);
  const info = useSubscriptionStore((state) => state.info);
  const infoUserId = useSubscriptionStore((state) => state.userId);

  const plan = userId !== null && infoUserId === userId ? info : null;
  const isLoaded = plan !== null;

  // A failed first read is repeated when the window gets focus.
  useEffect(() => {
    if (!userId || isLoaded) return;
    const load = () => {
      useSubscriptionStore
        .getState()
        .fetchInfo()
        .catch((error: unknown) => {
          console.warn("[Subscription] Could not load the current plan", error);
        });
    };
    if (useSubscriptionStore.getState().userId !== userId) load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [isLoaded, userId]);

  return plan;
}
