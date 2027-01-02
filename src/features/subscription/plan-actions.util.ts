import type { SubscriptionInfo } from "../../services/types/payments.types";
import { hasAtLeastTier, SubscriptionTier, TIER_LABELS } from "../../shared/types/subscription-tier.types";

export type PaidTier = SubscriptionTier.STARTER | SubscriptionTier.PRO;

export const PAID_TIERS: readonly PaidTier[] = [SubscriptionTier.STARTER, SubscriptionTier.PRO];

/** A change of an existing subscription, confirmed in `PlanChangeDialog`. */
export type PlanChangeKind = "activate" | "switch" | "keep";

/** What the button of a paid plan does for the current subscription; `none` is a disabled button that only informs. */
export interface PlanAction {
  kind: PlanChangeKind | "checkout" | "billing" | "none";
  label: string;
}

/** Formats a billing date from the API; null when it is missing or invalid. */
export function formatBillingDate(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(parsed);
}

/** True when the account already has a subscription, so another checkout must not start. */
export function hasSubscription(info: SubscriptionInfo): boolean {
  return (
    info.isTrialing ||
    info.tier !== SubscriptionTier.FREE ||
    info.status === "past_due" ||
    isActivating(info)
  );
}

/** Paddle runs the subscription, but its payment has not been confirmed yet, so the plan is still Free. */
export function isActivating(info: SubscriptionInfo): boolean {
  return info.isPaddleManaged && info.status === "active" && info.tier === SubscriptionTier.FREE;
}

/** The plan the person picked: the one they pay for, or the one their trial turns into. */
export function chosenTier(info: SubscriptionInfo): SubscriptionTier {
  return info.trialTier ?? info.tier;
}

/** Short name of the current plan, such as "Pro" or "Pro trial". */
export function planLabel(info: SubscriptionInfo): string {
  if (isActivating(info)) return "Activating…";
  const name = TIER_LABELS[chosenTier(info)];
  return info.isTrialing ? `${name} trial` : name;
}

/** Picks the action a paid plan offers; `info` is null for guests. */
export function resolvePlanAction(info: SubscriptionInfo | null, tier: PaidTier): PlanAction {
  const name = TIER_LABELS[tier];
  if (!info || !hasSubscription(info)) return { kind: "checkout", label: `Buy ${name}` };
  if (info.status === "past_due") return { kind: "billing", label: "Resolve billing" };
  if (isActivating(info)) return { kind: "none", label: "Activating…" };

  const isChosen = chosenTier(info) === tier;
  const date = formatBillingDate(info.currentPeriodEnd) ?? "the next billing date";
  if (info.cancelAtPeriodEnd) {
    return { kind: "none", label: isChosen ? `Ends on ${date}` : `Available after ${date}` };
  }
  if (info.isTrialing) {
    if (isChosen) return { kind: "activate", label: `Start ${name} now` };
    return {
      kind: "none",
      label: hasAtLeastTier(chosenTier(info), tier) ? "Included in your trial" : `Available after ${date}`,
    };
  }
  if (!info.isPaddleManaged) {
    return {
      kind: "none",
      label: !isChosen && hasAtLeastTier(info.tier, tier) ? "Included in your plan" : isChosen ? "Current Plan" : "Not available",
    };
  }
  if (isChosen) {
    return info.scheduledTier ? { kind: "keep", label: `Stay on ${name}` } : { kind: "none", label: "Current Plan" };
  }
  return info.scheduledTier === tier
    ? { kind: "none", label: `Starts on ${date}` }
    : { kind: "switch", label: `Switch to ${name} on ${date}` };
}
