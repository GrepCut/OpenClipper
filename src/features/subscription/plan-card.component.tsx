import { Box, Button, Grid, HStack, Text } from "@chakra-ui/react";
import { Check, Infinity as InfinityIcon, X } from "lucide-react";
import type { PlanBenefits, PublicBenefits } from "../../services/types/benefits.types";
import { useTheme } from "../../theme";
import { PLAN_CARD_COPY, planFeatureGroups } from "./plan-benefits.util";
import { planPalette, RECOMMENDED_BADGE } from "./plan-palette.util";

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

/** Header, price, buttons and the three feature groups: rows shared by all cards of the plans grid. */
const CARD_ROWS = 6;

/** Lays its sections on the rows of the parent grid, so they start at the same height in every card. */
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
    <Grid
      as="article"
      gridRow={`span ${CARD_ROWS}`}
      templateRows="subgrid"
      templateColumns="minmax(0, 1fr)"
      rowGap={3}
      minW={0}
      p={{ base: 5, xl: 6 }}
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
          <Text as="h3" fontSize="xl" fontWeight="700" lineHeight="1.2" color={palette.title}>
            {copy.name}
          </Text>
          {isRecommended ? (
            <Text
              as="span"
              transform="skewX(-12deg)"
              px={1.5}
              py={0.5}
              borderRadius="6px"
              fontSize="10px"
              fontWeight="800"
              fontStyle="italic"
              lineHeight="1.5"
              letterSpacing="0.025em"
              textTransform="uppercase"
              bg={RECOMMENDED_BADGE.bg}
              boxShadow={RECOMMENDED_BADGE.ring}
              color={RECOMMENDED_BADGE.text}
            >
              Recommended
            </Text>
          ) : null}
        </HStack>
        <Text mt={2} fontSize="sm" lineHeight="1.5" color={palette.muted}>
          {copy.desc}
        </Text>
      </Box>

      <Box pt={3}>
        <HStack gap={2} align="baseline">
          <Text
            fontSize="5xl"
            lineHeight="1"
            fontWeight="800"
            letterSpacing="-0.03em"
            color={palette.title}
          >
            ${plan.priceUsd}
          </Text>
          {plan.priceUsd > 0 ? (
            <Text fontSize="xs" fontWeight="600" color={palette.text}>
              + VAT
            </Text>
          ) : null}
          <Text fontSize="xs" color={palette.muted}>
            {copy.period}
          </Text>
        </HStack>
      </Box>

      <Box pt={3} pb={4}>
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
            fontSize="13px"
            fontWeight="500"
            color={palette.muted}
            _hover={{ bg: palette.panelBg, color: palette.title }}
            loading={secondary.loading}
            disabled={secondary.disabled || !secondary.onClick}
            onClick={secondary.onClick}
          >
            {secondary.label}
          </Button>
        ) : null}
        <Text mt={2.5} textAlign="center" fontSize="10px" lineHeight="1.6" color={palette.note}>
          {note}
        </Text>
      </Box>

      {planFeatureGroups(plan, benefits).map((group) => (
        <Box as="section" key={group.title} borderRadius="xl" px={{ base: 3.5, xl: 4 }} pt={3.5} pb={2.5} bg={palette.panelBg}>
          <Text as="h4" mb={1.5} fontSize="11px" fontWeight="600" color={palette.muted}>
            {group.title}
          </Text>
          <Box as="ul" listStyleType="none">
            {group.rows.map((row) => (
              <HStack
                as="li"
                key={row.label}
                minH={8}
                gap={2.5}
                fontSize="13px"
                color={row.enabled ? palette.text : palette.disabled}
              >
                {row.enabled ? (
                  <Check size={14} aria-label="Included" style={{ flexShrink: 0 }} />
                ) : (
                  <X size={14} aria-label="Not included" style={{ flexShrink: 0 }} />
                )}
                <Text as="span" flex="1" minW={0}>
                  {row.label}
                </Text>
                {row.enabled && (row.unlimited || row.chip) ? (
                  <Text
                    as="span"
                    flexShrink={0}
                    display="inline-flex"
                    alignItems="center"
                    h={5}
                    borderRadius="md"
                    px={2}
                    fontSize="11px"
                    fontWeight="600"
                    fontVariantNumeric="tabular-nums"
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
    </Grid>
  );
}
