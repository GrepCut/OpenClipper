import type { PlanBenefits, PublicBenefits } from "../../services/types/benefits.types";
import type { SubscriptionTier } from "../../shared/types/subscription-tier.types";

export const PLAN_CARD_COPY: Record<
  PlanBenefits["tier"],
  { name: string; desc: string; period: string; note: string }
> = {
  free: {
    name: "Free",
    desc: "Clip and export on your computer.",
    period: "forever",
    note: "Upload your files manually",
  },
  starter: {
    name: "Starter",
    desc: "Publish your clips straight from the app.",
    period: "per month",
    note: "Cancel anytime",
  },
  pro: {
    name: "Pro",
    desc: "Publish, and create faster with AI.",
    period: "per month",
    note: "Cancel anytime",
  },
};

export interface PlanFeatureRow {
  label: string;
  chip?: string;
  /** Shows an infinity sign in place of the chip text: the plan sets no monthly limit. */
  unlimited?: boolean;
  enabled: boolean;
}

export interface PlanFeatureGroup {
  title: string;
  rows: PlanFeatureRow[];
}

/** Picks the benefits row of a plan; throws when the API payload lacks it. */
export function planForTier(benefits: PublicBenefits, tier: SubscriptionTier): PlanBenefits {
  const plan = benefits.plans.find((candidate) => candidate.tier === tier);
  if (!plan) throw new Error(`Benefits payload has no ${tier} plan`);
  return plan;
}

/** Posts to X that the monthly credits of a plan cover. */
function xPostsPerMonth(plan: PlanBenefits, { publishing }: PublicBenefits): string {
  return Math.floor(plan.monthlyCredits / publishing.xCreditsPerPost).toLocaleString("en-US");
}

/** Feature lists of a card: publishing first, then the AI credits that both apps share, then what the same plan unlocks in GrepCut Studio. */
export function planFeatureGroups(
  plan: PlanBenefits,
  benefits: PublicBenefits,
): PlanFeatureGroup[] {
  const has = (capability: string) => plan.capabilities.includes(capability);
  return [
    {
      title: "Open Clipper",
      rows: [
        { label: "Publish to YouTube", unlimited: true, enabled: has("social_publishing") },
        { label: "Publish to TikTok", unlimited: true, enabled: has("social_publishing") },
        {
          label: "Publish to X",
          chip: `up to ${xPostsPerMonth(plan, benefits)} posts/mo`,
          enabled: has("x_publishing"),
        },
        { label: "Export to files, no watermark", enabled: true },
      ],
    },
    {
      title: "AI credits",
      rows: [
        {
          label: "Posts to X and AI tools",
          chip: `${plan.monthlyCredits.toLocaleString("en-US")}/mo`,
          enabled: plan.monthlyCredits > 0,
        },
      ],
    },
    {
      title: "In GrepCut Studio",
      rows: [
        { label: "Edit with your own AI agent", enabled: has("agent_workspace") },
        { label: "AI voice-over", enabled: has("speech_generation") },
        { label: "Built-in AI agent", enabled: has("agentic_chat") },
        { label: "AI images, video and music", enabled: has("video_generation") },
      ],
    },
  ];
}

/** What happens after the trial, shown under its button. Same wording as in GrepCut Studio. The trial never has credits, so it has no posts to X. */
export function trialNote(plan: PlanBenefits): string {
  return `Credits start with your first payment. $${plan.priceUsd}/mo after ${plan.trialDays} days, cancel anytime. Card required.`;
}
