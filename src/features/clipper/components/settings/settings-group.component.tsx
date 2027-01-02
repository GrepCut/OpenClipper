import type { ReactNode } from "react";
import { Box, VStack } from "@chakra-ui/react";
import { SecondaryMainTitle } from "../../../../shared/fonts/secondary-main-title.font";
import { useClipperUi } from "../../shared/use-clipper-ui.hook";

/** Titled section of the settings page. Hidden when none of its cards render. */
export function SettingsGroup({
  title,
  isFirst = false,
  children,
}: {
  title: string;
  /** The first section needs no line above it. */
  isFirst?: boolean;
  children: ReactNode;
}) {
  const { theme } = useClipperUi();

  return (
    <Box
      as="section"
      aria-label={title}
      {...(isFirst ? {} : { pt: 8, borderTop: "1px solid", borderColor: theme.border.primary })}
      css={{ "&:not(:has([data-settings-card]))": { display: "none" } }}
    >
      <SecondaryMainTitle as="h2" fontWeight="semibold" letterSpacing="-0.02em" mb={5}>
        {title}
      </SecondaryMainTitle>
      <VStack align="stretch" gap={4}>
        {children}
      </VStack>
    </Box>
  );
}
