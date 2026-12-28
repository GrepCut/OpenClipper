import { useAuthStore } from "../../shared/stores/use-auth-store.store";
import { SubscriptionTier } from "../../shared/types/subscription-tier.types";
import { useSocialStore } from "../../stores/use-social-store.store";
import { hasSubscription } from "./plan-actions.util";
import { useCurrentPlan } from "./use-current-plan.hook";

/**
 * - `checking`: the account has not been read yet
 * - `offer`: publishing needs a plan, and the plans can be shown
 * - `unavailable`: publishing needs a plan, but the current one could not be confirmed, for example offline
 * - `none`: the account has a plan
 */
export type PlanNeed = "checking" | "offer" | "unavailable" | "none";

/** Whether publishing needs a plan that the person lacks; guests always do. */
export function useNeedsPlan(): PlanNeed {
  const hasTriedInit = useAuthStore((state) => state.hasTriedInit);
  const isGuest = useAuthStore((state) => !state.user || !state.isAuthenticated);
  const lastKnownTier = useAuthStore((state) => state.user?.subscriptionTier);
  const isAllowedByServer = useSocialStore((state) => state.socialPublishing?.allowed === true);
  const info = useCurrentPlan();

  if (!hasTriedInit) return "checking";
  if (isGuest) return "offer";
  if (info) return hasSubscription(info) || isAllowedByServer ? "none" : "offer";
  return lastKnownTier === SubscriptionTier.STARTER || lastKnownTier === SubscriptionTier.PRO
    ? "none"
    : "unavailable";
}
