import { Text, VStack } from "@chakra-ui/react";
import { useTheme } from "../../../theme";
import { SecondaryMainTitle } from "../../../shared/fonts/secondary-main-title.font";
import { SettingsGroup } from "./settings/settings-group.component";
import { TranscriptionSection } from "./settings/transcription-section.component";
import { TranscriptTextSizeSection } from "./settings/transcript-text-size-section.component";
import { FillMetadataAgentPromptSection } from "./settings/fill-metadata-agent-prompt-section.component";
import { PlanSection } from "../../subscription/plan-section.component";
import { AppUpdateCard } from "../../settings/app-update-card.component";
import { DeleteAccountSection } from "../../settings/delete-account-section.component";

export function ClipperHomeSettingsView() {
  const { theme } = useTheme();

  return (
    <VStack align="stretch" gap={8}>
      <VStack align="start" gap={2} maxW="720px">
        <SecondaryMainTitle
          as="h1"
          fontSize={{ base: "2xl", md: "3xl" }}
          fontWeight="semibold"
          letterSpacing="-0.03em"
        >
          Settings
        </SecondaryMainTitle>
        <Text color={theme.text.muted} fontSize="md" lineHeight="1.6" maxW="36em">
          Manage your plan, transcription and editing preferences.
        </Text>
      </VStack>

      <SettingsGroup title="Account and app" isFirst>
        <PlanSection />
        <AppUpdateCard />
      </SettingsGroup>

      <SettingsGroup title="Transcription">
        <TranscriptionSection variant="flat" />
      </SettingsGroup>

      <SettingsGroup title="Editing and publishing">
        <TranscriptTextSizeSection />
        <FillMetadataAgentPromptSection />
      </SettingsGroup>

      <DeleteAccountSection />
    </VStack>
  );
}
