import { isActivating } from "./plan-actions.util";
import { useSubscriptionStore } from "./subscription.store";

const ACTIVATION_CHECKS = 12;
const ACTIVATION_CHECK_INTERVAL_MS = 5_000;

/** After a trial is ended early the plan changes only when the payment is confirmed, so it is read until then. */
export async function followActivation(): Promise<void> {
  for (let check = 0; check < ACTIVATION_CHECKS; check += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, ACTIVATION_CHECK_INTERVAL_MS));
    try {
      const info = await useSubscriptionStore.getState().fetchInfo();
      if (!info || (!info.isTrialing && !isActivating(info))) return;
    } catch (error) {
      console.warn("[Subscription] Activation check failed, will retry", error);
    }
  }
}
