import { create } from "zustand";
import { paymentsService } from "../../services/payments.service";
import type { PublicBenefits } from "../../services/types/benefits.types";
import type { SubscriptionInfo } from "../../services/types/payments.types";
import { selectOnlineUserId } from "../../shared/auth/account-access.util";
import { useAuthStore } from "../../shared/stores/use-auth-store.store";
import { refreshAllIntegrations } from "../../stores/refresh-all-integrations.util";

interface SubscriptionState {
  info: SubscriptionInfo | null;
  /** Account that `info` belongs to. */
  userId: string | null;
  benefits: PublicBenefits | null;
  benefitsFailed: boolean;
  /** Reads the plan of the signed-in account; publishing access follows when the plan has changed. */
  fetchInfo: () => Promise<SubscriptionInfo | null>;
  fetchBenefits: () => Promise<void>;
}

/** Id of the account that can reach the billing API; null for guests and offline sessions. */
export function onlineUserId(): string | null {
  return selectOnlineUserId(useAuthStore.getState());
}

function grantsSameAccess(a: SubscriptionInfo, b: SubscriptionInfo): boolean {
  return a.tier === b.tier && a.status === b.status && a.isTrialing === b.isTrialing;
}

export const useSubscriptionStore = create<SubscriptionState>((set, get) => ({
  info: null,
  userId: null,
  benefits: null,
  benefitsFailed: false,

  fetchInfo: async () => {
    const userId = onlineUserId();
    if (get().userId !== userId) set({ info: null, userId });
    if (!userId) return null;
    const info = await paymentsService.getSubscriptionInfo();
    if (onlineUserId() !== userId) return null;
    const previous = get().info;
    set({ info, userId });
    const { user, updateUser } = useAuthStore.getState();
    if (user && user.subscriptionTier !== info.tier) updateUser({ subscriptionTier: info.tier });
    if (previous && !grantsSameAccess(previous, info)) await refreshAllIntegrations();
    return info;
  },

  fetchBenefits: async () => {
    set({ benefitsFailed: false });
    try {
      set({ benefits: await paymentsService.getPublicBenefits() });
    } catch (error) {
      console.error("[Subscription] Could not load plan details", error);
      set({ benefitsFailed: true });
    }
  },
}));
