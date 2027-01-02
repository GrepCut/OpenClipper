import type { ReactNode } from "react";
import { Box, type BoxProps } from "@chakra-ui/react";
import { useTheme } from "../../theme";
import { SecondaryMainTitle } from "../fonts/secondary-main-title.font";

/** Surface shared by every card of the settings page. */
export function SettingsCard(props: BoxProps) {
  const { mode } = useTheme();
  const isDark = mode === "dark";

  return (
    <Box
      data-settings-card=""
      w="full"
      bg={isDark ? "whiteAlpha.50" : "white"}
      p={6}
      borderRadius="2xl"
      border="1px solid"
      borderColor={isDark ? "whiteAlpha.100" : "gray.100"}
      boxShadow={isDark ? "0 4px 24px rgba(0,0,0,0.2)" : "0 4px 24px rgba(0,0,0,0.04)"}
      {...props}
    />
  );
}

export function SettingsCardTitle({
  color,
  fontSize = "18px",
  children,
}: {
  color?: string;
  fontSize?: string;
  children: ReactNode;
}) {
  return (
    <SecondaryMainTitle as="h3" fontSize={fontSize} fontWeight="semibold" {...(color ? { color } : {})}>
      {children}
    </SecondaryMainTitle>
  );
}

/** Title row with a full-width line below, for a card that lists several items. Use inside a `SettingsCard` with `p={0}`. */
export function SettingsCardHeader({ title }: { title: string }) {
  const { theme } = useTheme();

  return (
    <Box
      px={6}
      py={5}
      borderBottom="1px solid"
      borderColor={theme.border.primary}
    >
      <SettingsCardTitle fontSize="20px">{title}</SettingsCardTitle>
    </Box>
  );
}
