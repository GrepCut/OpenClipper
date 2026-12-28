import { create } from "zustand";
import { useAuthStore } from "../../shared/stores/use-auth-store.store";
import { openExternalUrl } from "../../shared/utils/open-external-url.util";
import { appToast } from "../../shared/utils/toast.service";
import { usePaywallStore } from "./paywall.store";
import { hasSubscription, isActivating } from "./plan-actions.util";
import { onlineUserId, useSubscriptionStore } from "./subscription.store";

/** `waiting` = the payment page is open in the browser; `confirming` = the browser reported a finished payment. */
type CheckoutStatus = "idle" | "waiting" | "confirming";

interface CheckoutState {
  status: CheckoutStatus;
  url: string | null;
  /** Hiding the dialog does not stop the tracking, so a payment made later is still noticed. */
  isDialogOpen: boolean;
  openFailed: boolean;
  /** Account that is buying; a plan read for another account never finishes the checkout. */
  userId: string | null;
  transactionId: string | null;
  /** Last finished purchase, so its return link does not announce it again. */
  completedTransactionId: string | null;
  start: (url: string) => Promise<void>;
  reopen: () => Promise<void>;
  confirm: (transactionId: string | null) => void;
  check: () => Promise<void>;
  /** Hides the dialog and keeps tracking the payment. */
  close: () => void;
  /** Gives up on the payment. */
  stop: () => void;
}

const IDLE = {
  status: "idle",
  url: null,
  isDialogOpen: false,
  openFailed: false,
  userId: null,
  transactionId: null,
} as const;

let inFlight: Promise<void> | null = null;

/** Tracks a payment that the app handed over to the system browser. */
export const useCheckoutStore = create<CheckoutState>((set, get) => {
  /** Reads the plan once and finishes the checkout when the subscription is active. */
  const runCheck = async (): Promise<void> => {
    try {
      await useAuthStore.getState().ensureAuthLoaded();
      if (get().status === "idle") return;
      if (!useAuthStore.getState().isAuthenticated) {
        get().stop();
        return;
      }
      const current = onlineUserId();
      if (!current) return;
      const userId = get().userId ?? current;
      if (userId !== current) {
        get().stop();
        return;
      }
      set({ userId });
      const info = await useSubscriptionStore.getState().fetchInfo();
      if (!info || get().userId !== userId) return;
      if (!hasSubscription(info) || isActivating(info)) return;
      set((state) => ({ ...IDLE, completedTransactionId: state.transactionId }));
      usePaywallStore.getState().close();
      appToast.success(
        info.isTrialing ? "Your free trial has started" : "Your plan is active",
        "You can connect your accounts and publish now.",
      );
    } catch (error) {
      console.warn("[Checkout] Plan check failed, will retry", error);
    }
  };

  return {
    ...IDLE,
    completedTransactionId: null,

    start: async (url) => {
      set({
        status: "waiting",
        url,
        isDialogOpen: true,
        userId: onlineUserId(),
        transactionId: new URL(url).searchParams.get("_ptxn"),
      });
      await get().reopen();
    },

    reopen: async () => {
      const { url } = get();
      if (!url) return;
      set({ openFailed: false });
      try {
        await openExternalUrl(url);
      } catch (error) {
        console.error("[Checkout] Could not open the browser", error);
        if (get().url === url) set({ openFailed: true });
      }
    },

    confirm: (transactionId) => {
      const state = get();
      if (transactionId && transactionId === state.completedTransactionId) return;
      set({
        status: "confirming",
        isDialogOpen: true,
        openFailed: false,
        transactionId: transactionId ?? state.transactionId,
      });
      void get().check();
    },

    check: () => {
      inFlight ??= runCheck().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },

    close: () => set({ isDialogOpen: false }),

    stop: () => set(IDLE),
  };
});
