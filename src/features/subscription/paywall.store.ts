import axios from "axios";
import { create } from "zustand";
import type { SocialPublishablePlatform } from "../../services/types/social-auth.types";
import { useSocialStore } from "../../stores/use-social-store.store";
import { canPublishTo } from "./publishing-access.util";

const PAID_PLAN_REQUIRED = "PAID_PLAN_REQUIRED";

interface PaywallState {
  isOpen: boolean;
  /** Platform the person tried to use; null when the plans were opened directly. */
  platform: SocialPublishablePlatform | null;
  open: (platform?: SocialPublishablePlatform) => void;
  close: () => void;
}

export const usePaywallStore = create<PaywallState>((set) => ({
  isOpen: false,
  platform: null,
  open: (platform) => set({ isOpen: true, platform: platform ?? null }),
  close: () => set({ isOpen: false }),
}));

/** Opens the plans when the current plan lacks the platform. True means the caller must stop. */
export function blockedByPaywall(platform: SocialPublishablePlatform): boolean {
  if (canPublishTo(useSocialStore.getState(), platform)) return false;
  usePaywallStore.getState().open(platform);
  return true;
}

/** Opens the plans when the server refused because of the plan, for example after it expired. */
export function openPaywallForError(error: unknown, platform: SocialPublishablePlatform): boolean {
  if (!axios.isAxiosError(error) || error.response?.data?.code !== PAID_PLAN_REQUIRED) return false;
  usePaywallStore.getState().open(platform);
  return true;
}
