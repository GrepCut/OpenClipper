import { apiClient } from "../shared/utils/api-client.util";
import type { SubscriptionTier } from "../shared/types/subscription-tier.types";
import type { PublicBenefits } from "./types/benefits.types";
import type { CheckoutSession, SubscriptionInfo } from "./types/payments.types";

const REQUEST_TIMEOUT_MS = 15_000;

export const paymentsService = {
  getSubscriptionInfo: () =>
    apiClient
      .get<SubscriptionInfo>("/payments/subscription", { timeout: REQUEST_TIMEOUT_MS })
      .then((response) => response.data),

  getPublicBenefits: () =>
    apiClient
      .get<PublicBenefits>("/public/plans", { timeout: REQUEST_TIMEOUT_MS })
      .then((response) => response.data),

  createCheckoutSession: (tier: SubscriptionTier, trial: boolean) =>
    apiClient
      .post<CheckoutSession>("/payments/create-checkout-session", {
        tier,
        trial,
        customerType: "b2c",
        acceptedTermsAndPrivacy: true,
        acceptedImmediateAccessWaiver: true,
        client: "desktop",
      })
      .then((response) => response.data),

  createCustomerPortalSession: () =>
    apiClient
      .post<{ url: string }>("/payments/customer-portal-session")
      .then((response) => response.data),

  /** Ends the subscription or the trial with its current period; access stays until then. */
  cancelSubscription: () => apiClient.post("/payments/subscription/cancel"),

  /** Moves the subscription to another plan from the next billing period; the current plan undoes a scheduled move. */
  changePlan: (tier: SubscriptionTier) =>
    apiClient.post("/payments/subscription/change-plan", { tier }),

  /** Ends the trial now and charges the full price of its plan. */
  activateTrial: () => apiClient.post("/payments/subscription/activate-trial"),
};
