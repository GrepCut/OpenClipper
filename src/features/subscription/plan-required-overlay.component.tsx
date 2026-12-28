import type { ReactNode } from "react";
import { Box, type BoxProps } from "@chakra-ui/react";
import { useTheme } from "../../theme";

/** Gold of the plan cards on an opaque background, because the badge covers the edge of the button. */
const GOLD = {
  dark: { bg: "#2e2410", color: "#f5b544", borderColor: "rgba(245, 181, 68, 0.5)" },
  light: { bg: "#fdf0d5", color: "#92600a", borderColor: "rgba(146, 96, 10, 0.35)" },
} as const;

interface PlanRequiredOverlayProps extends BoxProps {
  /** Whether the action needs a paid plan that the account lacks. */
  locked: boolean;
  children: ReactNode;
}

/** Puts a "Starter / Pro" badge on the top right corner of a button; clicks pass through to the button. */
export function PlanRequiredOverlay({ locked, children, ...props }: PlanRequiredOverlayProps) {
  const { mode } = useTheme();

  return (
    <Box position="relative" {...props}>
      {children}
      {locked ? (
        <Box
          position="absolute"
          top="-8px"
          right="10px"
          zIndex={1}
          px={2}
          borderRadius="full"
          border="1px solid"
          fontSize="10px"
          fontWeight="700"
          lineHeight="16px"
          whiteSpace="nowrap"
          pointerEvents="none"
          {...GOLD[mode === "dark" ? "dark" : "light"]}
        >
          Starter / Pro
        </Box>
      ) : null}
    </Box>
  );
}
