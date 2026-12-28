import { chakra } from "@chakra-ui/react";
import { Star } from "lucide-react";
import type { SubscriptionInfo } from "../../services/types/payments.types";
import { SubscriptionTier } from "../../shared/types/subscription-tier.types";
import { useTheme } from "../../theme";
import { usePaywallStore } from "./paywall.store";
import { chosenTier, planLabel } from "./plan-actions.util";

/** Name of the current plan; a click opens the plans. */
export function PlanBadge({ info }: { info: SubscriptionInfo }) {
  const { theme } = useTheme();
  const openPlans = usePaywallStore((state) => state.open);
  const label = planLabel(info);
  const tier = chosenTier(info);
  const isPaid = tier !== SubscriptionTier.FREE;

  return (
    <chakra.button
      type="button"
      display="inline-flex"
      alignItems="center"
      gap={1.5}
      flexShrink={0}
      mr={1}
      px={3}
      py={1}
      borderRadius="full"
      border="1px solid"
      borderColor={isPaid ? theme.border.primary : "transparent"}
      bg={theme.surface.hover}
      color={isPaid ? theme.text.primary : theme.text.muted}
      fontSize="xs"
      fontWeight="700"
      whiteSpace="nowrap"
      cursor="pointer"
      data-no-drag=""
      title="See plans"
      aria-label={`Current plan: ${label}. See plans`}
      onClick={() => openPlans()}
      _hover={{ filter: "brightness(1.12)" }}
    >
      {isPaid ? (
        <Star
          size={12}
          aria-hidden
          fill={tier === SubscriptionTier.PRO ? "currentColor" : "none"}
          style={{ flexShrink: 0 }}
        />
      ) : null}
      {label}
    </chakra.button>
  );
}
