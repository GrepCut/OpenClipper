import { useState } from "react";
import { HStack, Text, VStack } from "@chakra-ui/react";
import { paymentsService } from "../../services/payments.service";
import type { SubscriptionInfo } from "../../services/types/payments.types";
import { StyledModal, StyledModalFooter } from "../../shared/components/styled-modal.component";
import { TIER_LABELS } from "../../shared/types/subscription-tier.types";
import { appToast } from "../../shared/utils/toast.service";
import { useTheme } from "../../theme";
import { chosenTier, formatBillingDate } from "./plan-actions.util";
import { PLAN_DIALOG_Z_INDEX } from "./subscription.constants";

interface CancelSubscriptionDialogProps {
  info: SubscriptionInfo;
  onClose: () => void;
  onCancelled: () => void;
}

/** Confirms ending the subscription or the trial with its current period. */
export function CancelSubscriptionDialog({
  info,
  onClose,
  onCancelled,
}: CancelSubscriptionDialogProps) {
  const { theme } = useTheme();
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const { isTrialing } = info;
  const title = isTrialing ? "Cancel trial" : "Cancel subscription";
  const rows = [
    { label: "Plan", value: TIER_LABELS[chosenTier(info)] },
    { label: "Access until", value: formatBillingDate(info.currentPeriodEnd) },
  ];

  const close = () => {
    if (!submitting) onClose();
  };

  const submit = async () => {
    setSubmitting(true);
    setFailed(false);
    try {
      await paymentsService.cancelSubscription();
      appToast.success(
        isTrialing ? "Trial cancelled" : "Subscription cancelled",
        isTrialing
          ? "You keep access until the trial ends and will not be charged."
          : "Your plan stays active until the end of the current billing period.",
      );
      onCancelled();
      onClose();
    } catch (error) {
      console.error("[Subscription] Could not cancel", error);
      setFailed(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <StyledModal
      isOpen
      onClose={close}
      title={title}
      zIndex={PLAN_DIALOG_Z_INDEX}
      closeOnOverlayClick={!submitting}
      isLoading={submitting}
      footer={
        <StyledModalFooter
          onCancel={close}
          onSubmit={() => void submit()}
          cancelText={isTrialing ? "Keep trial" : "Keep subscription"}
          submitText={isTrialing ? "Cancel trial" : "Cancel at period end"}
          submitColorScheme="red"
          isLoading={submitting}
        />
      }
    >
      <VStack align="stretch" gap={3} fontSize="sm">
        {rows.map(({ label, value }) =>
          value ? (
            <HStack key={label} justify="space-between" gap={4}>
              <Text color={theme.text.muted}>{label}</Text>
              <Text fontWeight="700" color={theme.text.primary}>
                {value}
              </Text>
            </HStack>
          ) : null,
        )}
        <Text color={theme.text.muted}>
          {isTrialing
            ? "Your card will not be charged. Publishing stops when the trial ends."
            : "There are no further charges. Publishing stops when the current period ends."}
        </Text>
        {failed ? (
          <Text color={theme.status.danger} role="alert">
            We could not cancel right now. Try again in a moment.
          </Text>
        ) : null}
      </VStack>
    </StyledModal>
  );
}
