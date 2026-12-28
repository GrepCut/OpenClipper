import { useEffect } from "react";
import { Box, Button, HStack, Text } from "@chakra-ui/react";
import { Lock } from "lucide-react";
import type { PublicBenefits } from "../../services/types/benefits.types";
import type { SubscriptionInfo } from "../../services/types/payments.types";
import { OutlinedActionButton } from "../../shared/components/buttons/outlined-action-button.component";
import { SubscriptionTier } from "../../shared/types/subscription-tier.types";
import { useSocialStore } from "../../stores/use-social-store.store";
import { useTheme } from "../../theme";
import { ClipperPlatformIcon } from "../clipper/components/clipper-platform-icon.component";
import { openCustomerPortal } from "./open-customer-portal.util";
import { usePaywallStore } from "./paywall.store";
import { planForTier } from "./plan-benefits.util";
import { planPalette } from "./plan-palette.util";
import { useSubscriptionStore } from "./subscription.store";
import { useCurrentPlan } from "./use-current-plan.hook";
import { useNeedsPlan } from "./use-needs-plan.hook";

/** Colors of the recommended plan, the same in both modes. */
const PROMO = planPalette(true, "dark");

interface BannerCopy {
  title: string;
  description: string;
  action: "plans" | "billing";
}

/** What blocks a subscriber. Null when the plan itself is not what blocks publishing, for example while it is being activated. */
function describeLock(info: SubscriptionInfo): BannerCopy | null {
  if (info.status === "past_due") {
    return {
      title: "Publishing is paused",
      description: "Your last payment failed. Update your card to continue.",
      action: "billing",
    };
  }
  if (info.isTrialing) {
    return {
      title: "Posts to X are not part of the trial",
      description: info.cancelAtPeriodEnd
        ? "YouTube and TikTok work until the trial ends."
        : "They start with your first payment. YouTube and TikTok work now.",
      action: "plans",
    };
  }
  return null;
}

/** Artwork of the recommended card, faded out on the left so the text stays readable. */
const PROMO_BACKGROUND = {
  bg: PROMO.cardBg,
  bgImage: `linear-gradient(90deg, ${PROMO.cardBg} calc(100% - 900px), transparent calc(100% - 400px)), ${PROMO.cardBgImage}`,
  bgSize: "100% 100%, 900px auto",
  bgPos: "0 0, right -240px",
  bgRepeat: "no-repeat",
  boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.14)",
} as const;

/** Offers publishing in the look of the recommended card; the button opens the plans. */
function PlansPromo({
  benefits,
  onOpenPlans,
}: {
  benefits: PublicBenefits | null;
  onOpenPlans: () => void;
}) {
  const terms = benefits
    ? `From $${planForTier(benefits, SubscriptionTier.STARTER).priceUsd}/month, cancel anytime.`
    : "Cancel anytime.";

  return (
    <HStack
      as="section"
      aria-label="Publishing plans"
      justify="space-between"
      gap={5}
      flexShrink={0}
      p={5}
      borderRadius="2xl"
      {...PROMO_BACKGROUND}
    >
      <HStack gap={4} minW={0}>
        <HStack gap={1.5} flexShrink={0} aria-hidden>
          <ClipperPlatformIcon platform="youtube" size={28} />
          <ClipperPlatformIcon platform="tiktok" size={28} />
          <ClipperPlatformIcon platform="twitter" size={28} />
        </HStack>
        <Box minW={0}>
          <Text fontSize="lg" fontWeight="bold" lineHeight="1.35" color={PROMO.title}>
            Post your clips without leaving Open Clipper
          </Text>
          <Text fontSize="sm" color={PROMO.muted}>
            Unlimited YouTube and TikTok posts, plus posts to X. {terms}
          </Text>
        </Box>
      </HStack>
      <Button
        flexShrink={0}
        h="44px"
        px={6}
        borderRadius="full"
        fontSize="sm"
        fontWeight="700"
        bg="rgba(8, 8, 12, 0.55)"
        color={PROMO.ctaText}
        border="1px solid rgba(255, 255, 255, 0.22)"
        backdropFilter="blur(14px)"
        boxShadow="inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 4px 16px rgba(0, 0, 0, 0.3)"
        _hover={{ bg: "rgba(8, 8, 12, 0.75)", borderColor: "rgba(255, 255, 255, 0.4)" }}
        onClick={onOpenPlans}
      >
        See plans
      </Button>
    </HStack>
  );
}

/** Says once per page that publishing needs a plan; hidden when the plan covers every platform. */
export function PlanRequiredBanner() {
  const { theme } = useTheme();
  const info = useCurrentPlan();
  const benefits = useSubscriptionStore((state) => state.benefits);
  const openPlans = usePaywallStore((state) => state.open);
  const needsPlan = useNeedsPlan() === "offer";
  // Counts as limited until the first status, which not every page with the banner loads.
  const isLimited = useSocialStore(
    (state) => !state.socialPublishing?.allowed || !state.xPublishing?.allowed,
  );

  useEffect(() => {
    const store = useSubscriptionStore.getState();
    if (needsPlan && !store.benefits) void store.fetchBenefits();
  }, [needsPlan]);

  if (needsPlan) return <PlansPromo benefits={benefits} onOpenPlans={() => openPlans()} />;
  const copy = info && isLimited ? describeLock(info) : null;
  if (!copy) return null;

  return (
    <HStack
      as="section"
      aria-label="Plan required"
      justify="space-between"
      gap={4}
      flexShrink={0}
      px={5}
      py={3.5}
      borderRadius="2xl"
      border="1px solid"
      borderColor={theme.border.primary}
      bg={theme.background.card}
    >
      <HStack gap={3} minW={0}>
        <Box flexShrink={0} color={theme.text.muted}>
          <Lock size={18} aria-hidden />
        </Box>
        <Box minW={0}>
          <Text fontSize="sm" fontWeight="semibold" color={theme.text.primary}>
            {copy.title}
          </Text>
          <Text fontSize="sm" color={theme.text.muted}>
            {copy.description}
          </Text>
        </Box>
      </HStack>
      <OutlinedActionButton
        flexShrink={0}
        onClick={() => (copy.action === "billing" ? void openCustomerPortal() : openPlans())}
      >
        {copy.action === "billing" ? "Resolve billing" : "See plans"}
      </OutlinedActionButton>
    </HStack>
  );
}
