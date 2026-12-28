import { useState } from "react";
import { Text, VStack } from "@chakra-ui/react";
import axios from "axios";
import { paymentsService } from "../../services/payments.service";
import type { PublicBenefits } from "../../services/types/benefits.types";
import type { SubscriptionInfo } from "../../services/types/payments.types";
import { StyledModal, StyledModalFooter } from "../../shared/components/styled-modal.component";
import { TIER_LABELS } from "../../shared/types/subscription-tier.types";
import { appToast } from "../../shared/utils/toast.service";
import { useTheme } from "../../theme";
import {
  chosenTier,
  formatBillingDate,
  type PaidTier,
  type PlanChangeKind,
} from "./plan-actions.util";
import { planForTier } from "./plan-benefits.util";
import { PLAN_DIALOG_Z_INDEX } from "./subscription.constants";

export interface PlanChange {
  kind: PlanChangeKind;
  tier: PaidTier;
}

interface PlanChangeDialogProps {
  change: PlanChange;
  info: SubscriptionInfo;
  benefits: PublicBenefits;
  onClose: () => void;
  onChanged: (change: PlanChange) => void;
}

const ERROR_MESSAGES: Record<string, string> = {
  TRIAL_ACTIVATION_UNAVAILABLE:
    "We could not confirm the payment. Check your plan in Settings before you try again.",
  TRIAL_ALREADY_ENDED: "Your trial has already ended. Reopen the plans to see your current one.",
  SUBSCRIPTION_CANCELLATION_SCHEDULED:
    "This subscription is already cancelled, so its plan can no longer be changed.",
  SUBSCRIPTION_NOT_ACTIVE:
    "This subscription is not active, so its plan cannot be changed right now.",
};

/** Turns an error code of the plan endpoints into a sentence. */
function describePlanChangeError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.response?.status === 402)
      return "The payment did not go through, so the plan was not started. Update your card in Paddle billing and try again.";
    const message = String(error.response?.data?.message ?? "");
    const code = Object.keys(ERROR_MESSAGES).find((candidate) => message.includes(candidate));
    if (code) return ERROR_MESSAGES[code];
  }
  return "We could not change your plan right now. Try again in a moment.";
}

/** Texts of the dialog; every price is the full monthly one, because plans are never prorated. */
function describeChange(
  { kind, tier }: PlanChange,
  info: SubscriptionInfo,
  benefits: PublicBenefits,
) {
  const name = TIER_LABELS[tier];
  const current = TIER_LABELS[chosenTier(info)];
  const plan = planForTier(benefits, tier);
  const price = `$${plan.priceUsd}`;
  const date = formatBillingDate(info.currentPeriodEnd) ?? "the next billing date";
  const credits = `${name} includes ${plan.monthlyCredits.toLocaleString("en-US")} AI credits a month. They arrive with that payment.`;

  switch (kind) {
    case "activate":
      return {
        title: `Start ${name} now`,
        lines: [
          `Your trial ends now and your saved card is charged ${price} plus any tax today. A new monthly period starts with this payment.`,
          credits,
        ],
        submit: `Pay ${price} and start`,
        success: `${name} is starting. Your plan updates as soon as the payment is confirmed, usually within a minute.`,
      };
    case "switch":
      return {
        title: `Switch to ${name}`,
        lines: [
          `Nothing is charged today. ${current} stays active until ${date}. From that day you pay ${price} per month plus any tax.`,
          credits,
        ],
        submit: "Schedule the switch",
        success: `Your plan changes to ${name} on ${date}.`,
      };
    case "keep":
      return {
        title: `Stay on ${name}`,
        lines: [
          `The scheduled plan change is cancelled. ${name} renews on ${date} for ${price} per month plus any tax.`,
        ],
        submit: `Stay on ${name}`,
        success: `You stay on ${name}.`,
      };
  }
}

/** Confirms and carries out one change of an existing subscription. */
export function PlanChangeDialog({
  change,
  info,
  benefits,
  onClose,
  onChanged,
}: PlanChangeDialogProps) {
  const { theme } = useTheme();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = describeChange(change, info, benefits);

  const close = () => {
    if (!submitting) onClose();
  };

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await (change.kind === "activate"
        ? paymentsService.activateTrial()
        : paymentsService.changePlan(change.tier));
      appToast.success(copy.title, copy.success);
      onChanged(change);
      onClose();
    } catch (cause) {
      setError(describePlanChangeError(cause));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <StyledModal
      isOpen
      onClose={close}
      title={copy.title}
      zIndex={PLAN_DIALOG_Z_INDEX}
      closeOnOverlayClick={!submitting}
      isLoading={submitting}
      footer={
        <StyledModalFooter
          onCancel={close}
          onSubmit={() => void submit()}
          submitText={copy.submit}
          isLoading={submitting}
        />
      }
    >
      <VStack align="stretch" gap={3}>
        {copy.lines.map((line) => (
          <Text key={line} fontSize="sm" color={theme.text.muted}>
            {line}
          </Text>
        ))}
        {error ? (
          <Text fontSize="sm" color={theme.status.danger} role="alert">
            {error}
          </Text>
        ) : null}
      </VStack>
    </StyledModal>
  );
}
