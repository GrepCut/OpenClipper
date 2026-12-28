import { useCallback, useEffect, useState } from "react";
import { Box, HStack, Stack, Text, VStack } from "@chakra-ui/react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  CircleX,
  CreditCard,
  RotateCcw,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import type { SubscriptionInfo } from "../../services/types/payments.types";
import { OutlinedActionButton } from "../../shared/components/buttons/outlined-action-button.component";
import { SecondaryMainTitle } from "../../shared/fonts/secondary-main-title.font";
import { SpecificTitle } from "../../shared/fonts/specific-title.font";
import { SubscriptionTier, TIER_LABELS } from "../../shared/types/subscription-tier.types";
import { useTheme } from "../../theme";
import { CancelSubscriptionDialog } from "./cancel-subscription-dialog.component";
import { followActivation } from "./follow-activation.util";
import { openCustomerPortal } from "./open-customer-portal.util";
import { usePaywallStore } from "./paywall.store";
import {
  chosenTier,
  formatBillingDate,
  hasSubscription,
  isActivating,
  PAID_TIERS,
  planLabel,
  resolvePlanAction,
} from "./plan-actions.util";
import { planForTier } from "./plan-benefits.util";
import { PlanChangeDialog, type PlanChange } from "./plan-change-dialog.component";
import { useSubscriptionStore } from "./subscription.store";
import { useCurrentPlan } from "./use-current-plan.hook";

interface PlanStatus {
  icon: LucideIcon;
  tone: string;
  title: string;
  description: string;
  /** What happens on the next billing date. */
  next: string;
}

/** The one thing worth knowing about the subscription right now. */
function describeStatus(info: SubscriptionInfo): PlanStatus {
  const plan = TIER_LABELS[chosenTier(info)];
  const date = formatBillingDate(info.currentPeriodEnd) ?? "the end of the current period";

  if (!hasSubscription(info)) {
    return {
      icon: Sparkles,
      tone: "gray.400",
      title: "You are on the Free plan",
      description:
        "Publishing to YouTube, TikTok and X needs a plan. Clipping and exporting to files stay free.",
      next: "Nothing to pay",
    };
  }
  if (isActivating(info)) {
    return {
      icon: CalendarClock,
      tone: "orange.400",
      title: "Your plan is being activated",
      description: "We are waiting for the payment confirmation, which usually takes less than a minute.",
      next: "Waiting for payment",
    };
  }
  if (info.status === "past_due") {
    return {
      icon: AlertTriangle,
      tone: "red.400",
      title: "Your last payment failed",
      description: "Publishing is paused. Update your card in Paddle billing to continue.",
      next: "Payment needed",
    };
  }
  if (info.cancelAtPeriodEnd) {
    return {
      icon: CircleX,
      tone: "orange.400",
      title: `Your ${info.isTrialing ? `${plan} trial` : "subscription"} is cancelled`,
      description: info.isTrialing
        ? `You keep access until ${date} and will not be charged.`
        : `${plan} stays active until ${date}. There are no further charges.`,
      next: "Plan ends, no charge",
    };
  }
  if (info.isTrialing) {
    return {
      icon: CalendarClock,
      tone: "green.400",
      title: `Your ${plan} trial runs until ${date}`,
      description: `${plan} then starts automatically at its full monthly price.`,
      next: `First ${plan} payment`,
    };
  }
  if (info.scheduledTier) {
    const next = TIER_LABELS[info.scheduledTier];
    return {
      icon: ArrowRightLeft,
      tone: "orange.400",
      title: `Your plan changes to ${next} on ${date}`,
      description: `From that day you pay the full monthly price of ${next}. Until then ${plan} stays active.`,
      next: `Changes to ${next}`,
    };
  }
  return {
    icon: CheckCircle2,
    tone: "green.400",
    title: `${plan} is active`,
    description: info.isPaddleManaged
      ? `It renews automatically on ${date}.`
      : "This plan was added to your account without a Paddle subscription.",
    next: info.isPaddleManaged ? `${plan} renews` : info.currentPeriodEnd ? "Plan ends" : "Nothing to pay",
  };
}

/** Subscription card of the settings: its state, the next plan, billing and cancellation. */
export function PlanSection() {
  const { theme, mode } = useTheme();
  const info = useCurrentPlan();
  const benefits = useSubscriptionStore((state) => state.benefits);
  const benefitsFailed = useSubscriptionStore((state) => state.benefitsFailed);
  const { fetchInfo, fetchBenefits } = useSubscriptionStore.getState();
  const openPlans = usePaywallStore((state) => state.open);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [isCancelOpen, setIsCancelOpen] = useState(false);
  const [planChange, setPlanChange] = useState<PlanChange | null>(null);

  const refresh = useCallback(() => {
    fetchInfo().catch((error: unknown) => {
      console.warn("[Subscription] Could not refresh the plan", error);
    });
  }, [fetchInfo]);

  // The plan can also change outside the app, for example in Paddle billing.
  useEffect(() => {
    refresh();
    void fetchBenefits();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [fetchBenefits, refresh]);

  if (!info) return null;

  const subscribed = hasSubscription(info);
  const status = describeStatus(info);
  const tier = chosenTier(info);
  const canManageBilling = info.isPaddleManaged && subscribed;
  const canCancel =
    info.isPaddleManaged &&
    info.status !== "past_due" &&
    (info.tier !== SubscriptionTier.FREE || info.isTrialing);
  const planChanges = PAID_TIERS.flatMap((paidTier) => {
    const { kind, label } = resolvePlanAction(info, paidTier);
    if (kind !== "activate" && kind !== "switch" && kind !== "keep") return [];
    const text =
      kind === "keep" && info.scheduledTier
        ? `Cancel switch to ${TIER_LABELS[info.scheduledTier]}`
        : label;
    return [{ kind, tier: paidTier, label: text }];
  });

  const manageBilling = async () => {
    setOpeningPortal(true);
    await openCustomerPortal();
    setOpeningPortal(false);
  };

  const handleChanged = (change: PlanChange) => {
    if (change.kind === "activate") void followActivation();
    else refresh();
  };

  // An unpaid or activating subscription reports the Free tier, whose price would be misleading.
  const hasPrice = !subscribed || tier !== SubscriptionTier.FREE;
  const isDark = mode === "dark";
  const tiles = [
    {
      label: "Current plan",
      title: planLabel(info),
      detail: benefits && hasPrice
        ? `$${planForTier(benefits, tier).priceUsd} per month${subscribed ? " plus any tax" : ""}`
        : null,
    },
    {
      label: "Next billing",
      title: (subscribed && formatBillingDate(info.currentPeriodEnd)) || "No date",
      detail: status.next,
    },
  ];

  return (
    <Box
      bg={isDark ? "whiteAlpha.50" : "white"}
      p={4}
      borderRadius="2xl"
      border="1px solid"
      borderColor={isDark ? "whiteAlpha.100" : "gray.100"}
      boxShadow={isDark ? "0 4px 24px rgba(0,0,0,0.2)" : "0 4px 24px rgba(0,0,0,0.04)"}
    >
      <VStack align="stretch" gap={4}>
        <Stack
          direction={{ base: "column", md: "row" }}
          justify="space-between"
          align={{ base: "stretch", md: "center" }}
          gap={4}
        >
          <Box>
            <SecondaryMainTitle>Subscription</SecondaryMainTitle>
            <Text fontSize="sm" color={theme.text.muted}>
              Manage your plan, scheduled changes and Paddle billing.
            </Text>
          </Box>
          <HStack gap={3} flexWrap="wrap">
            <OutlinedActionButton onClick={() => openPlans()}>
              {subscribed ? "See plans" : "Upgrade"}
            </OutlinedActionButton>
            {canManageBilling ? (
              <OutlinedActionButton
                loading={openingPortal}
                onClick={() => void manageBilling()}
                startIcon={<CreditCard size={16} />}
              >
                Paddle billing
              </OutlinedActionButton>
            ) : null}
            {canCancel ? (
              <OutlinedActionButton
                tone="danger"
                disabled={info.cancelAtPeriodEnd}
                onClick={() => setIsCancelOpen(true)}
                startIcon={<CircleX size={16} />}
              >
                {info.isTrialing ? "Cancel trial" : "Cancel subscription"}
              </OutlinedActionButton>
            ) : null}
          </HStack>
        </Stack>

        <Stack
          direction={{ base: "column", md: "row" }}
          justify="space-between"
          align={{ base: "stretch", md: "center" }}
          gap={3}
          p={3}
          borderRadius="2xl"
          bg={isDark ? "whiteAlpha.50" : "gray.50"}
          borderWidth="1px"
          borderColor={isDark ? "whiteAlpha.100" : "gray.200"}
        >
          <HStack gap={3} align="start" flex={1} minW={0}>
            <Box as={status.icon} color={status.tone} boxSize={5} mt="2px" flexShrink={0} />
            <VStack align="start" gap={1} flex={1} minW={0}>
              <SpecificTitle>{status.title}</SpecificTitle>
              <Text fontSize="sm" color={theme.text.muted}>
                {status.description}
              </Text>
              {benefitsFailed && !benefits && planChanges.length > 0 ? (
                <Text fontSize="sm" color={theme.status.danger} role="alert">
                  We could not load the plan prices, so the plan cannot be changed yet.
                </Text>
              ) : null}
            </VStack>
          </HStack>
          {planChanges.length > 0 ? (
            <HStack gap={3} flexWrap="wrap" flexShrink={0}>
              {benefitsFailed && !benefits ? (
                <OutlinedActionButton
                  onClick={() => void fetchBenefits()}
                  startIcon={<RotateCcw size={16} />}
                >
                  Retry
                </OutlinedActionButton>
              ) : (
                planChanges.map(({ kind, tier: target, label }) => (
                  <OutlinedActionButton
                    key={target}
                    disabled={!benefits}
                    onClick={() => setPlanChange({ kind, tier: target })}
                    startIcon={kind === "keep" ? <CircleX size={16} /> : <ArrowRightLeft size={16} />}
                  >
                    {label}
                  </OutlinedActionButton>
                ))
              )}
            </HStack>
          ) : null}
        </Stack>

        <Stack direction={{ base: "column", md: "row" }} gap={4}>
          {tiles.map(({ label, title, detail }) => (
            <Box
              key={label}
              flex={1}
              p={3}
              borderRadius="2xl"
              bg={isDark ? "rgba(255,255,255,0.03)" : "gray.50"}
            >
              <Text fontSize="xs" color={theme.text.muted} textTransform="uppercase" mb={1}>
                {label}
              </Text>
              <SpecificTitle>{title}</SpecificTitle>
              {detail ? (
                <Text fontSize="sm" color={theme.text.secondary}>
                  {detail}
                </Text>
              ) : null}
            </Box>
          ))}
        </Stack>
      </VStack>

      {isCancelOpen ? (
        <CancelSubscriptionDialog
          info={info}
          onClose={() => setIsCancelOpen(false)}
          onCancelled={refresh}
        />
      ) : null}
      {planChange && benefits ? (
        <PlanChangeDialog
          change={planChange}
          info={info}
          benefits={benefits}
          onClose={() => setPlanChange(null)}
          onChanged={handleChanged}
        />
      ) : null}
    </Box>
  );
}
