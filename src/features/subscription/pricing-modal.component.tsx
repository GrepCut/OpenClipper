import { useCallback, useEffect, useState } from "react";
import { Grid, Text, VStack } from "@chakra-ui/react";
import { RotateCcw } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { paymentsService } from "../../services/payments.service";
import type { PublicBenefits } from "../../services/types/benefits.types";
import type { SubscriptionInfo } from "../../services/types/payments.types";
import { rememberAuthReturnPath } from "../../shared/auth/auth-return-path.util";
import { AppLoader } from "../../shared/components/app-loader.component";
import { OutlinedActionButton } from "../../shared/components/buttons/outlined-action-button.component";
import { StyledModal } from "../../shared/components/styled-modal.component";
import { useAuthStore } from "../../shared/stores/use-auth-store.store";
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

/** Fits the 1152px plans grid of GrepCut Studio plus the dialog padding and scrollbar. */
const MODAL_WIDTH = "min(calc(100vw - 32px), 1208px)";

/** Guests see the plans like a Free account. They see the trial too; whether they can get it is known only after the login. */
const GUEST_INFO: SubscriptionInfo = {
  status: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  tier: SubscriptionTier.FREE,
  scheduledTier: null,
  isTrialing: false,
  trialTier: null,
  trialEligible: true,
  isPaddleManaged: false,
};

/** Subscribers get a line on their billing state; without a plan the cards speak for themselves. */
function describePlans(info: SubscriptionInfo): string | null {
  if (info.isTrialing)
    return "Your trial covers YouTube and TikTok. Posts to X use AI credits, which start with your first payment.";
  if (info.status === "past_due")
    return "Your last payment failed, so publishing is paused. Update your card to continue.";
  if (hasSubscription(info))
    return "A plan change starts with your next billing period, at the full price and with the full credits of the new plan.";
  return null;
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
  const navigate = useNavigate();
  const location = useLocation();
  const isGuest = useAuthStore(
    (state) => state.hasTriedInit && (!state.user || !state.isAuthenticated),
  );
  const accountInfo = useSubscriptionStore((state) => state.info);
  const info = isGuest ? GUEST_INFO : accountInfo;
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
    if (isGuest) {
      rememberAuthReturnPath(`${location.pathname}${location.search}${location.hash}`);
      close();
      navigate("/auth");
      return;
    }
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
      loading: pending?.tier === tier && !pending.trial,
      disabled: pending !== null,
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
                loading: pending?.tier === tier && pending.trial,
                disabled: pending !== null,
              }
            : action
        }
        secondary={offersTrial ? action : undefined}
      />
    );
  };

  const platformName = platform ? PLATFORM_LABELS[platform] : null;
  const description = info ? describePlans(info) : null;
  const failed = (benefitsFailed && !benefits) || (infoFailed && !info);

  return (
    <>
      <StyledModal
        isOpen={isOpen}
        onClose={close}
        title={platformName ? `Publish to ${platformName} from Open Clipper` : "Choose your plan"}
        contentWidth={MODAL_WIDTH}
        zIndex={PAYWALL_Z_INDEX}
        showCloseButton
        isRoomy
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
          <VStack align="stretch" gap={5}>
            {description ? (
              <Text fontSize="sm" color={theme.text.muted}>
                {description}
              </Text>
            ) : null}
            <Grid
              templateColumns={{ base: "1fr", md: "repeat(3, minmax(0, 1fr))" }}
              gap={5}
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
