import { useEffect, useRef } from "react";
import { HStack, Spinner, Text, VStack } from "@chakra-ui/react";
import { StyledModal, StyledModalFooter } from "../../shared/components/styled-modal.component";
import { OutlinedActionButton } from "../../shared/components/buttons/outlined-action-button.component";
import { useTheme } from "../../theme";
import { useCheckoutStore } from "./checkout.store";
import { PLAN_DIALOG_Z_INDEX } from "./subscription.constants";

const POLL_INTERVAL_MS = 5_000;
const POLL_LIMIT_MS = 30 * 60_000;

/** Tracks a payment made in the browser, also while hidden, and closes by itself once the plan is active. */
export function CheckoutDialog() {
  const { theme } = useTheme();
  const status = useCheckoutStore((state) => state.status);
  const url = useCheckoutStore((state) => state.url);
  const openFailed = useCheckoutStore((state) => state.openFailed);
  const isOpen = useCheckoutStore((state) => state.isDialogOpen);
  const { check, close, reopen, stop } = useCheckoutStore.getState();
  const pollingEnded = useRef(false);
  const isTracking = status !== "idle";
  const isConfirming = status === "confirming";

  useEffect(() => {
    if (!isTracking) return;
    pollingEnded.current = false;
    const checkNow = () => void check();
    const interval = window.setInterval(checkNow, POLL_INTERVAL_MS);
    const limit = window.setTimeout(() => {
      window.clearInterval(interval);
      pollingEnded.current = true;
      if (!useCheckoutStore.getState().isDialogOpen) stop();
    }, POLL_LIMIT_MS);
    window.addEventListener("focus", checkNow);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(limit);
      window.removeEventListener("focus", checkNow);
    };
  }, [check, isTracking, status, stop, url]);

  /** Hides the dialog; once polling has ended, nothing is left to wait for in the background. */
  const dismiss = () => (pollingEnded.current ? stop() : close());

  return (
    <StyledModal
      isOpen={isOpen}
      onClose={dismiss}
      title={isConfirming ? "Confirming your payment" : "Finish in your browser"}
      zIndex={PLAN_DIALOG_Z_INDEX}
      closeOnOverlayClick={false}
      footer={
        isConfirming || !url ? (
          <OutlinedActionButton onClick={dismiss}>Close</OutlinedActionButton>
        ) : (
          <StyledModalFooter
            onCancel={dismiss}
            cancelText="Close"
            onSubmit={() => void reopen()}
            submitText="Open again"
          />
        )
      }
    >
      <VStack align="stretch" gap={4}>
        <Text fontSize="sm" color={theme.text.muted}>
          {isConfirming
            ? "This usually takes a few seconds. You can close this window and keep working."
            : "We opened the secure Paddle checkout in your browser. Publishing unlocks here automatically after the payment."}
        </Text>
        {openFailed ? (
          <Text fontSize="sm" color={theme.status.danger} role="alert">
            We could not open your browser. Check your default browser and try again.
          </Text>
        ) : (
          <HStack gap={3} color={theme.text.muted} fontSize="sm">
            <Spinner size="sm" />
            <Text>{isConfirming ? "Activating your plan…" : "Waiting for payment…"}</Text>
          </HStack>
        )}
      </VStack>
    </StyledModal>
  );
}
