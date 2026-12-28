import type { SubscriptionTier } from "../../shared/types/subscription-tier.types";

export interface PlanBenefits {
  tier: `${SubscriptionTier}`;
  priceUsd: number;
  /** Length of the free trial, 0 when the plan has none. */
  trialDays: number;
  monthlyCredits: number;
  capabilities: string[];
}

/** The part of `GET /public/benefits` that the plan cards show. */
export interface PublicBenefits {
  plans: PlanBenefits[];
  publishing: { xCreditsPerPost: number };
}
