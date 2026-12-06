import React, { useEffect, useState } from "react";
import { HStack, Text, VStack } from "@chakra-ui/react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { MainButton } from "../../../../shared/components/buttons/main-button.component";
import { OutlinedActionButton } from "../../../../shared/components/buttons/outlined-action-button.component";
import { StyledModal } from "../../../../shared/components/styled-modal.component";
import { StyledAlert } from "../../../../shared/components/ui/styled-alert.component";
import { appToast } from "../../../../shared/utils/toast.service";
import type {
  OpenInStudioPhase,
  OpenInStudioProgress,
} from "../../lib/studio-import/build-studio-import.util";
import { useClipperUi } from "../../shared/use-clipper-ui.hook";
import { ClipperProgressBar } from "../clipper-progress-bar.component";

const PHASE_LABELS: Record<OpenInStudioPhase, string> = {
  preparing: "Cutting clip…",
  thumbnails: "Generating thumbnails…",
  staging: "Staging import…",
  opening: "Preparing Studio link…",
};

interface OpenInStudioProgressModalProps {
  isOpen: boolean;
  progress: OpenInStudioProgress | null;
  readyUrl: string | null;
  onClose: () => void;
  onOpenInBrowser: (url: string) => void;
}

export function OpenInStudioProgressModal({
  isOpen,
  progress,
  readyUrl,
  onClose,
  onOpenInBrowser,
}: OpenInStudioProgressModalProps) {
  const { theme } = useClipperUi();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [readyUrl, isOpen]);

  const phase = progress?.phase ?? "preparing";
  const ratio = progress?.ratio ?? 0;
  const isReady = Boolean(readyUrl);

  const handleCopy = async () => {
    if (!readyUrl) return;
    try {
      await navigator.clipboard.writeText(readyUrl);
      setCopied(true);
      appToast.success("Studio link copied", "Paste it into Chrome, Edge, or Arc to import.");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      appToast.error("Copy failed", "Select the link manually and copy it with Cmd+C.");
    }
  };

  return (
    <StyledModal
      isOpen={isOpen}
      onClose={isReady ? onClose : () => undefined}
      title={isReady ? "Ready to open in Studio" : "Opening Studio"}
      size={isReady ? "md" : "sm"}
      isLoading={!isReady}
      closeOnOverlayClick={isReady}
      footer={
        isReady && readyUrl ? (
          <HStack w="full" justify="flex-end" gap={2}>
            <OutlinedActionButton onClick={onClose}>
              Close
            </OutlinedActionButton>
            <MainButton
              h="38px"
              px={4}
              fontSize="sm"
              borderRadius="xl"
              onClick={() => onOpenInBrowser(readyUrl)}
              gap={2}
            >
              <ExternalLink size={15} />
              Open in browser
            </MainButton>
          </HStack>
        ) : undefined
      }
    >
      {isReady && readyUrl ? (
        <VStack gap={4} align="stretch" py={1}>
          <Text fontSize="sm" color={theme.text.primary} lineHeight="1.6">
            Your clip is staged and ready. Keep Open Clipper running while Studio imports it.
          </Text>

          <StyledAlert
            status="warning"
            title="Using Safari?"
            description="Safari blocks local transfers from Open Clipper to Studio. Copy the link below and open it in Google Chrome (or Edge / Arc), where automatic import works normally."
          />

          <VStack align="stretch" gap={1.5}>
            <Text
              fontSize="xs"
              fontWeight="600"
              color={theme.text.muted}
              textTransform="uppercase"
              letterSpacing="0.04em"
            >
              Studio import link
            </Text>
            <HStack
              w="full"
              pl={3}
              pr={1.5}
              py={1.5}
              gap={2}
              borderRadius="xl"
              bg={theme.surface.subtle}
              border="1px solid"
              borderColor={theme.border.primary}
            >
              <Text
                flex={1}
                minW={0}
                fontFamily="mono"
                fontSize="xs"
                color={theme.text.primary}
                whiteSpace="nowrap"
                overflow="hidden"
                textOverflow="ellipsis"
                title={readyUrl}
                userSelect="all"
              >
                {readyUrl}
              </Text>
              <OutlinedActionButton
                h="30px"
                px={3}
                fontSize="xs"
                flexShrink={0}
                startIcon={copied ? <Check size={14} /> : <Copy size={14} />}
                onClick={() => void handleCopy()}
              >
                {copied ? "Copied" : "Copy"}
              </OutlinedActionButton>
            </HStack>
          </VStack>
        </VStack>
      ) : (
        <VStack gap={4} align="stretch" py={2}>
          <Text fontSize="sm" color={theme.text.muted}>
            {PHASE_LABELS[phase]}
          </Text>
          <ClipperProgressBar label="Progress" value={ratio} />
        </VStack>
      )}
    </StyledModal>
  );
}
