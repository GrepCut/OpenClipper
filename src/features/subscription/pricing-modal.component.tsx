import { useCallback, useEffect, useState } from "react";
import { Grid, Text, VStack } from "@chakra-ui/react";
import { RotateCcw } from "lucide-react";
import { paymentsService } from "../../services/payments.service";
import type { PublicBenefits } from "../../services/types/benefits.types";
import type { SubscriptionInfo } from "../../services/types/payments.types";
import { AppLoader } from "../../shared/components/app-loader.component";
import { OutlinedActionButton } from "../../shared/components/buttons/outlined-action-button.component";
import { StyledModal } from "../../shared/components/styled-modal.component";
import { SubscriptionTier } from "../../shared/types/subscription-tier.types";
import { appToast } from "../../shared/utils/toast.service";
import { useTheme } from "../../theme";
import { PLATFORM_LABELS } from "../clipper/components/clipper-social-publish-dialog.constants";
import { getStudioBaseUrl } from "../clipper/lib/studio-import/build-studio-import.util";
import { publishErrorMessage } from "../clipper/shared/clipper-social-publish-record.util";
import { buildCheckoutUrl } from "./checkout-url.util";
import { useCheckoutStore } from "./checkout.store";
import { followActivation } from "./follow-activation.util";
import { openCustomerPortal } from "./open-customer-portal.util";
import { usePaywallStore } from "./paywall.store";
import {
  chosenTier,
  hasSubscription,
  PAID_TIERS,
  resolvePlanAction,
  type PaidTier,
} from "./plan-actions.util";
import { PLAN_CARD_COPY, planForTier, trialNote } from "./plan-benefits.util";
import { PlanCard } from "./plan-card.component";
import { PlanChangeDialog, type PlanChange } from "./plan-change-dialog.component";
import { PAYWALL_Z_INDEX } from "./subscription.constants";
import { useSubscriptionStore } from "./subscription.store";

function describePlans(info: SubscriptionInfo, platformName: string | null): string {
  if (info.isTrialing)
    return "Your trial covers YouTube and TikTok. Posts to X use AI credits, which start with your first payment.";
  if (info.status === "past_due")
    return "Your last payment failed, so publishing is paused. Update your card to continue.";
  if (hasSubscription(info))
    return "A plan change starts with your next billing period, at the full price and with the full credits of the new plan.";
  const target = platformName ?? "YouTube, TikTok and X";
  return `Connecting accounts and publishing to ${target} needs a plan. Clipping and exporting to files stay free.`;
}

/** People come here to publish, which Starter covers; subscribers are pointed to Pro, never to a downgrade. */
function recommendedTier(info: SubscriptionInfo): PaidTier {
  return hasSubscription(info) ? SubscriptionTier.PRO : SubscriptionTier.STARTER;
}

/** The three plans, opened by the paywall, the header or the settings. */
export function PricingModal() {
  const { theme } = useTheme();
  const isOpen = usePaywallStore((state) => state.isOpen);
  const platform = usePaywallStore((state) => state.platform);
  const close = usePaywallStore((state) => state.close);
  const info = useSubscriptionStore((state) => state.info);
  const benefits = useSubscriptionStore((state) => state.benefits);
  const benefitsFailed = useSubscriptionStore((state) => state.benefitsFailed);
  const { fetchInfo, fetchBenefits } = useSubscriptionStore.getState();
  const [infoFailed, setInfoFailed] = useState(false);
  const [planChange, setPlanChange] = useState<PlanChange | null>(null);
  const [pending, setPending] = useState<{ tier: PaidTier; trial: boolean } | null>(null);

  const load = useCallback(() => {
    setInfoFailed(false);
    void fetchBenefits();
    fetchInfo().catch((error: unknown) => {
      console.error("[Subscription] Could not load the current plan", error);
      setInfoFailed(true);
    });
  }, [fetchBenefits, fetchInfo]);

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen, load]);

  const subscribe = async (tier: PaidTier, trial: boolean) => {
    setPending({ tier, trial });
    try {
      const checkout = await paymentsService.createCheckoutSession(tier, trial);
      await useCheckoutStore
        .getState()
        .start(buildCheckoutUrl(getStudioBaseUrl(), tier, trial, checkout));
    } catch (error) {
      appToast.error("Could not open the checkout", publishErrorMessage(error, "Please try again."));
    } finally {
      setPending(null);
    }
  };

  const handleChanged = (change: PlanChange) => {
    if (change.kind === "activate") {
      void followActivation();
      return;
    }
    load();
  };

  const renderFreeCard = (loaded: PublicBenefits, current: SubscriptionInfo) => {
    const isCurrent = !hasSubscription(current);
    const managed = {
      label: "Manage subscription",
      onClick: () => void openCustomerPortal(),
    };
    const granted = { label: "Included in your plan" };
    return (
      <PlanCard
        benefits={loaded}
        plan={planForTier(loaded, SubscriptionTier.FREE)}
        isCurrent={isCurrent}
        note={PLAN_CARD_COPY.free.note}
        primary={
          isCurrent ? { label: "Current Plan" } : current.isPaddleManaged ? managed : granted
        }
      />
    );
  };

  const renderPaidCard = (loaded: PublicBenefits, current: SubscriptionInfo, tier: PaidTier) => {
    const plan = planForTier(loaded, tier);
    const { kind, label } = resolvePlanAction(current, tier);
    const offersTrial = kind === "checkout" && plan.trialDays > 0 && current.trialEligible;
    const button = (trial: boolean) => ({
      loading: pending?.tier === tier && pending.trial === trial,
      disabled: pending !== null,
    });
    const handlers = {
      checkout: () => void subscribe(tier, false),
      billing: () => void openCustomerPortal(),
      none: undefined,
    };
    const action = {
      label,
      onClick:
        kind === "activate" || kind === "switch" || kind === "keep"
          ? () => setPlanChange({ kind, tier })
          : handlers[kind],
      ...button(false),
    };
    return (
      <PlanCard
        key={tier}
        benefits={loaded}
        plan={plan}
        isCurrent={hasSubscription(current) && chosenTier(current) === tier}
        isRecommended={recommendedTier(current) === tier}
        note={offersTrial ? trialNote(plan) : PLAN_CARD_COPY[plan.tier].note}
        primary={
          offersTrial
            ? {
                label: `Start ${plan.trialDays}-day free trial`,
                onClick: () => void subscribe(tier, true),
                ...button(true),
              }
            : action
        }
        secondary={offersTrial ? action : undefined}
      />
    );
  };

  const platformName = platform ? PLATFORM_LABELS[platform] : null;
  const failed = (benefitsFailed && !benefits) || (infoFailed && !info);

  return (
    <>
      <StyledModal
        isOpen={isOpen}
        onClose={close}
        title={platformName ? `Publish to ${platformName} from Open Clipper` : "Choose your plan"}
        contentWidth="min(calc(100vw - 64px), 1120px)"
        zIndex={PAYWALL_Z_INDEX}
        footer={<OutlinedActionButton onClick={close}>Not now</OutlinedActionButton>}
      >
        {failed ? (
          <VStack gap={3} py={10}>
            <Text color={theme.text.muted} fontSize="sm">
              We could not load the plans. Check your connection and try again.
            </Text>
            <OutlinedActionButton onClick={load} startIcon={<RotateCcw size={14} />}>
              Retry
            </OutlinedActionButton>
          </VStack>
        ) : benefits && info ? (
          <VStack align="stretch" gap={4}>
            <Text fontSize="sm" color={theme.text.muted}>
              {describePlans(info, platformName)}
            </Text>
            <Grid
              templateColumns={{ base: "1fr", md: "repeat(3, minmax(0, 1fr))" }}
              gap={4}
              alignItems="stretch"
            >
              {renderFreeCard(benefits, info)}
              {PAID_TIERS.map((tier) => renderPaidCard(benefits, info, tier))}
            </Grid>
          </VStack>
        ) : (
          <VStack py={16}>
            <AppLoader />
          </VStack>
        )}
      </StyledModal>

      {planChange && info && benefits ? (
        <PlanChangeDialog
          change={planChange}
          info={info}
          benefits={benefits}
          onClose={() => setPlanChange(null)}
          onChanged={handleChanged}
        />
      ) : null}
    </>
  );
}
