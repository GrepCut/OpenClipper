import { Box, HStack, IconButton, Text, VStack } from "@chakra-ui/react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { useTheme } from "../../../../theme";
import { SecondaryMainTitle } from "../../../../shared/fonts/secondary-main-title.font";
import { OutlinedActionButton } from "../../../../shared/components/buttons/outlined-action-button.component";
import { playingWordCss } from "../../shared/theme.util";
import {
  TRANSCRIPT_TEXT_SIZE_DEFAULT_PX,
  TRANSCRIPT_TEXT_SIZE_MAX_PX,
  TRANSCRIPT_TEXT_SIZE_MIN_PX,
  TRANSCRIPT_TEXT_SIZE_STEP_PX,
  useTranscriptTextSizeStore,
} from "../../shared/use-transcript-text-size.store";

export function TranscriptTextSizeSection() {
  const { theme, mode } = useTheme();
  const textSizePx = useTranscriptTextSizeStore((state) => state.textSizePx);
  const setTextSizePx = useTranscriptTextSizeStore((state) => state.setTextSizePx);

  return (
    <Box
      w="full"
      bg={mode === "dark" ? "whiteAlpha.50" : "white"}
      p={4}
      borderRadius="2xl"
      border="1px solid"
      borderColor={mode === "dark" ? "whiteAlpha.100" : "gray.100"}
      boxShadow={
        mode === "dark"
          ? "0 4px 24px rgba(0,0,0,0.2)"
          : "0 4px 24px rgba(0,0,0,0.04)"
      }
    >
      <VStack align="stretch" gap={4}>
        <HStack justify="space-between" align="start" gap={4} flexWrap="wrap">
          <VStack align="start" gap={2} flex="1" minW="260px">
            <SecondaryMainTitle>Transcript text size</SecondaryMainTitle>
            <Text fontSize="sm" color={theme.text.muted} lineHeight="1.6">
              Only changes the transcript text you read and edit next to the video. The app
              interface and the captions in your exported videos stay the same.
            </Text>
          </VStack>
          <OutlinedActionButton
            size="sm"
            startIcon={<RotateCcw size={16} />}
            onClick={() => setTextSizePx(TRANSCRIPT_TEXT_SIZE_DEFAULT_PX)}
            disabled={textSizePx === TRANSCRIPT_TEXT_SIZE_DEFAULT_PX}
            whiteSpace="nowrap"
          >
            Reset to default
          </OutlinedActionButton>
        </HStack>

        {/* Above the preview, so the buttons stay put while the paragraph grows. */}
        <HStack gap={2} role="group" aria-label="Transcript text size">
          <IconButton
            aria-label="Decrease transcript text size"
            size="sm"
            variant="outline"
            borderRadius="full"
            borderColor={theme.border.primary}
            color={theme.text.primary}
            disabled={textSizePx <= TRANSCRIPT_TEXT_SIZE_MIN_PX}
            onClick={() => setTextSizePx(textSizePx - TRANSCRIPT_TEXT_SIZE_STEP_PX)}
            _hover={{ bg: theme.surface.hover }}
          >
            <Minus size={16} />
          </IconButton>
          <Text
            fontSize="sm"
            fontWeight="semibold"
            color={theme.text.primary}
            minW="56px"
            textAlign="center"
            aria-live="polite"
          >
            {textSizePx} px
          </Text>
          <IconButton
            aria-label="Increase transcript text size"
            size="sm"
            variant="outline"
            borderRadius="full"
            borderColor={theme.border.primary}
            color={theme.text.primary}
            disabled={textSizePx >= TRANSCRIPT_TEXT_SIZE_MAX_PX}
            onClick={() => setTextSizePx(textSizePx + TRANSCRIPT_TEXT_SIZE_STEP_PX)}
            _hover={{ bg: theme.surface.hover }}
          >
            <Plus size={16} />
          </IconButton>
        </HStack>

        <Box
          p={4}
          w="full"
          maxW="512px"
          borderRadius="2xl"
          bg={mode === "dark" ? "rgba(255,255,255,0.03)" : "gray.50"}
        >
          <Text fontSize="xs" color={theme.text.muted} mb={2}>
            Example preview
          </Text>
          <Text
            fontSize={`${textSizePx}px`}
            lineHeight="1.8"
            color={theme.text.primary}
            css={{ "& [data-playing]": playingWordCss }}
          >
            Lorem ipsum dolor sit amet, <span data-playing="">consectetur</span> adipiscing
            elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad
            minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea
            commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse
            cillum dolore eu fugiat nulla pariatur.
          </Text>
        </Box>
      </VStack>
    </Box>
  );
}
