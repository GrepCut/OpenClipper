import { Box, Button, HStack, Text, VStack } from "@chakra-ui/react";
import { Check, Infinity as InfinityIcon, X } from "lucide-react";
import type { PlanBenefits, PublicBenefits } from "../../services/types/benefits.types";
import { useTheme } from "../../theme";
import { PLAN_CARD_COPY, planFeatureGroups } from "./plan-benefits.util";
import { planPalette } from "./plan-palette.util";

export interface PlanCardButton {
  label: string;
  /** Missing on a button that only informs, which is shown disabled. */
  onClick?: () => void;
  loading?: boolean;
  disabled?: boolean;
}

interface PlanCardProps {
  benefits: PublicBenefits;
  plan: PlanBenefits;
  primary: PlanCardButton;
  secondary?: PlanCardButton;
  note: string;
  isCurrent: boolean;
  isRecommended?: boolean;
}

export function PlanCard({
  benefits,
  plan,
  primary,
  secondary,
  note,
  isCurrent,
  isRecommended = false,
}: PlanCardProps) {
  const { mode } = useTheme();
  const palette = planPalette(isRecommended, mode);
  const copy = PLAN_CARD_COPY[plan.tier];

  return (
    <VStack
      as="article"
      align="stretch"
      gap={4}
      minW={0}
      p={4}
      borderRadius="2xl"
      bg={palette.cardBg}
      bgImage={palette.cardBgImage}
      bgSize="100% auto"
      bgPos="top"
      bgRepeat="no-repeat"
      boxShadow={isCurrent ? palette.currentRing : palette.ring}
    >
      <Box>
        <HStack gap={2.5}>
          <Text as="h3" fontSize="2xl" fontWeight="900" lineHeight="1" color={palette.title}>
            {copy.name}
          </Text>
          {isRecommended ? (
            <Text
              as="span"
              px={2}
              py={0.5}
              borderRadius="full"
              fontSize="10px"
              fontWeight="800"
              bg={palette.ctaBg}
              color={palette.ctaText}
            >
              Recommended
            </Text>
          ) : null}
        </HStack>
        <Text mt={1.5} fontSize="sm" color={palette.muted}>
          {copy.desc}
        </Text>
      </Box>

      <Box>
        <HStack gap={2} align="baseline">
          <Text fontSize="3xl" fontWeight="900" color={palette.title}>
            ${plan.priceUsd}
          </Text>
          <Text fontSize="xs" color={palette.muted}>
            {copy.period}
          </Text>
        </HStack>
        <Text fontSize="xs" color={palette.muted}>
          {plan.monthlyCredits > 0
            ? `${plan.monthlyCredits.toLocaleString("en-US")} AI credits / month`
            : "No AI credits"}
        </Text>
      </Box>

      <Box minH="142px">
        <Button
          w="100%"
          h="44px"
          borderRadius="full"
          fontSize="sm"
          fontWeight="600"
          bg={palette.ctaBg}
          color={palette.ctaText}
          _hover={{ bg: palette.ctaHoverBg }}
          _disabled={{ opacity: 0.6, cursor: "default" }}
          loading={primary.loading}
          disabled={primary.disabled || !primary.onClick}
          onClick={primary.onClick}
        >
          {primary.label}
        </Button>
        {secondary ? (
          <Button
            mt={1.5}
            w="100%"
            h="36px"
            variant="ghost"
            borderRadius="full"
            fontSize="sm"
            fontWeight="600"
            color={palette.text}
            _hover={{ bg: palette.panelBg }}
            loading={secondary.loading}
            disabled={secondary.disabled || !secondary.onClick}
            onClick={secondary.onClick}
          >
            {secondary.label}
          </Button>
        ) : null}
        <Text mt={2} textAlign="center" fontSize="11px" lineHeight="1.45" color={palette.muted}>
          {note}
        </Text>
      </Box>

      {planFeatureGroups(plan, benefits).map((group) => (
        <Box as="section" key={group.title} borderRadius="xl" px={3.5} py={2.5} bg={palette.panelBg}>
          <Text as="h4" mb={1} fontSize="xs" fontWeight="800" color={palette.title}>
            {group.title}
          </Text>
          <Box as="ul" listStyleType="none">
            {group.rows.map((row, index) => (
              <HStack
                as="li"
                key={row.label}
                minH={8}
                gap={2}
                fontSize="xs"
                color={row.enabled ? palette.text : palette.disabled}
                borderTop={index === 0 ? "none" : "1px solid"}
                borderColor={palette.divider}
              >
                {row.enabled ? (
                  <Check size={12} aria-label="Included" style={{ flexShrink: 0 }} />
                ) : (
                  <X size={12} aria-label="Not included" style={{ flexShrink: 0 }} />
                )}
                <Text as="span" flex="1" minW={0}>
                  {row.label}
                </Text>
                {row.enabled && (row.unlimited || row.chip) ? (
                  <Text
                    as="span"
                    flexShrink={0}
                    borderRadius="sm"
                    px={1.5}
                    fontSize="10px"
                    fontWeight="700"
                    bg={palette.chipBg}
                    color={palette.chipText}
                  >
                    {row.unlimited ? (
                      <InfinityIcon size={16} role="img" aria-label="Unlimited" />
                    ) : (
                      row.chip
                    )}
                  </Text>
                ) : null}
              </HStack>
            ))}
          </Box>
        </Box>
      ))}
    </VStack>
  );
}
