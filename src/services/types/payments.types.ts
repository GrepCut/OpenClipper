import type { SubscriptionTier } from "../../shared/types/subscription-tier.types";

export interface SubscriptionInfo {
  status: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  tier: SubscriptionTier;
  scheduledTier: SubscriptionTier | null;
  isTrialing: boolean;
  /** Plan the running trial turns into, null without a trial. */
  trialTier: SubscriptionTier | null;
  trialEligible: boolean;
  isPaddleManaged: boolean;
}

export interface CheckoutSession {
  transactionId: string | null;
  immediateTotal?: number | null;
  nextRecurringTotal?: number | null;
  nextPaymentDate?: string | null;
}
