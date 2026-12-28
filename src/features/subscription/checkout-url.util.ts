import type { CheckoutSession } from "../../services/types/payments.types";
import type { PaidTier } from "./plan-actions.util";

/** Address of the web checkout; Paddle only runs on its approved domain, so the app cannot host it. */
export function buildCheckoutUrl(
  studioBaseUrl: string,
  tier: PaidTier,
  trial: boolean,
  checkout: CheckoutSession,
): string {
  if (!checkout.transactionId) throw new Error("The checkout could not be created.");
  const url = new URL(`${studioBaseUrl.replace(/\/+$/, "")}/checkout`);
  const params: Record<string, string | number | null | undefined> = {
    client: "openclipper",
    tier,
    _ptxn: checkout.transactionId,
    trial: trial ? "1" : null,
    immediateTotal: checkout.immediateTotal,
    nextRecurringTotal: checkout.nextRecurringTotal,
    nextPaymentDate: checkout.nextPaymentDate,
  };
  for (const [key, value] of Object.entries(params))
    if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
  return url.href;
}
