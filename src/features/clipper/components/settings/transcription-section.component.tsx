import React from "react";
import { HStack, StackSeparator, Text, VStack, useDisclosure } from "@chakra-ui/react";
import { Download, Trash2 } from "lucide-react";
import { OutlinedActionButton } from "../../../../shared/components/buttons/outlined-action-button.component";
import { SettingsCard, SettingsCardHeader } from "../../../../shared/components/settings-card.component";
import { formatDownloadCaption } from "../../shared/logger.util";
import { useClipperUi } from "../../shared/use-clipper-ui.hook";
import {
  accordionStatusText,
  useParakeetModelDownload,
} from "../../hooks/use-parakeet-model-download.hook";
import { ClipperProgressBar } from "../clipper-progress-bar.component";
import { SettingSection } from "./setting-controls.component";
import { DeleteParakeetModelModal } from "./delete-parakeet-model-modal.component";
import { TranscriptionModelRow } from "./transcription-model-row.component";
import { CloudTranscriptionProviderRow } from "./cloud-transcription-provider-row.component";
import { useWhisperModelStatus } from "../../hooks/use-whisper-model-status.hook";
import { useVocalsIsolateModelStatus } from "../../hooks/use-vocals-isolate-model-status.hook";
import {
  loadClipperSettings,
  saveGroqModel,
  saveOpenrouterModel,
  saveTranscriptionEngine,
} from "../../settings/settings-storage.util";
import {
  CLOUD_WHISPER_MODELS,
  type CloudWhisperModel,
} from "../../../../services/cloud-whisper-models.util";
import type { ClipperTranscriptionEngine } from "../../settings/settings.util";

interface TranscriptionSectionProps {
  defaultOpen?: boolean;
  variant?: "accordion" | "flat";
}

export const TranscriptionSection: React.FC<TranscriptionSectionProps> = ({
  defaultOpen = false,
  variant = "accordion",
}) => {
  const { theme } = useClipperUi();
  const model = useParakeetModelDownload();
  const whisper = useWhisperModelStatus();
  const demucs = useVocalsIsolateModelStatus();
  const [activeEngine, setActiveEngine] = React.useState<ClipperTranscriptionEngine>(
    () => loadClipperSettings().transcription.engine,
  );

  const selectEngine = (engine: ClipperTranscriptionEngine) => {
    saveTranscriptionEngine(engine);
    setActiveEngine(engine);
  };

  const [groqModel, setGroqModel] = React.useState<CloudWhisperModel>(
    () => loadClipperSettings().transcription.groqModel,
  );

  const selectGroqModel = (next: CloudWhisperModel) => {
    saveGroqModel(next);
    setGroqModel(next);
  };

  const [openrouterModel, setOpenrouterModel] = React.useState<CloudWhisperModel>(
    () => loadClipperSettings().transcription.openrouterModel,
  );

  const selectOpenrouterModel = (next: CloudWhisperModel) => {
    saveOpenrouterModel(next);
    setOpenrouterModel(next);
  };

  const {
    open: isDeleteOpen,
    onOpen: onDeleteOpen,
    onClose: onDeleteClose,
  } = useDisclosure();
  const {
    open: isDeleteVocalsOpen,
    onOpen: onDeleteVocalsOpen,
    onClose: onDeleteVocalsClose,
  } = useDisclosure();

  const deleteModal = (
    <DeleteParakeetModelModal
      isOpen={isDeleteOpen}
      onClose={onDeleteClose}
      onConfirm={model.handleDelete}
    />
  );

  const deleteVocalsModal = (
    <DeleteParakeetModelModal
      isOpen={isDeleteVocalsOpen}
      onClose={onDeleteVocalsClose}
      onConfirm={demucs.handleDelete}
      title="Delete voice isolation model"
      message="Remove the voice isolation model from this device? You will need to download it again (~67 MB) before transcribing."
    />
  );

  const vocalsControls = (
    <TranscriptionModelRow
      name="Voice isolation"
      description="Separates speech from music and background noise, so captions are more accurate. Needed for all transcription, local and cloud."
      size="~67 MB"
      badge={demucs.badge}
      provider={demucs.activeProvider}
      showDownload={demucs.showDownload}
      showDelete={demucs.showDelete}
      downloading={demucs.downloading}
      downloadProgress={demucs.downloadProgress}
      downloadReceived={demucs.downloadReceived}
      downloadTotal={demucs.downloadTotal}
      error={
        demucs.error ??
        (!demucs.installed && !demucs.downloading
          ? "Download this model before transcribing."
          : null)
      }
      onDownload={() => void demucs.handleDownload()}
      onDeleteOpen={onDeleteVocalsOpen}
    />
  );

  if (variant === "flat") {
    return (
      <>
        <SettingsCard p={0} overflow="hidden">
          <SettingsCardHeader title="Local models" />
          <VStack align="stretch" gap={6} p={6} separator={<StackSeparator borderColor={theme.border.primary} />}>
            {vocalsControls}
            <TranscriptionModelRow
              selected={activeEngine === "parakeet"}
              onSelect={model.modelStatus?.installed ? () => selectEngine("parakeet") : undefined}
              badge={model.badge}
              provider={model.activeProvider}
              showDownload={model.showDownload}
              showDelete={model.showDelete}
              downloading={model.downloading}
              downloadProgress={model.downloadProgress}
              downloadReceived={model.downloadReceived}
              downloadTotal={model.downloadTotal}
              error={model.error}
              onDownload={() => void model.handleDownload()}
              onDeleteOpen={onDeleteOpen}
            />
            <TranscriptionModelRow
              name="Whisper Large v3 Turbo"
              description="Creates captions on your computer. More accurate, but a larger download."
              size="~1.75 GB"
              selected={activeEngine === "whisper"}
              onSelect={whisper.installed ? () => selectEngine("whisper") : undefined}
              badge={whisper.badge}
              provider={whisper.activeProvider}
              showDownload={whisper.showDownload}
              showDelete={whisper.showDelete}
              downloading={whisper.downloading}
              downloadProgress={whisper.downloadProgress}
              downloadReceived={whisper.downloadReceived}
              downloadTotal={whisper.downloadTotal}
              error={
                whisper.error ??
                (!whisper.installed && !whisper.downloading
                  ? "Whisper is not installed on this device yet."
                  : null)
              }
              onDownload={() => void whisper.handleDownload()}
              onDeleteOpen={() => void whisper.handleDelete()}
            />
          </VStack>
        </SettingsCard>
        <SettingsCard p={0} overflow="hidden">
          <SettingsCardHeader title="Cloud providers" />
          <VStack align="stretch" gap={6} p={6} separator={<StackSeparator borderColor={theme.border.primary} />}>
            <CloudTranscriptionProviderRow
              provider="groq"
              name="Groq Whisper"
              description="Creates captions online with your Groq API key. The audio of your video is sent to Groq."
              keyHint="Groq API key from console.groq.com"
              selected={activeEngine === "groq"}
              onSelect={() => selectEngine("groq")}
              models={CLOUD_WHISPER_MODELS}
              selectedModel={groqModel}
              onSelectModel={(id) => selectGroqModel(id as CloudWhisperModel)}
            />
            <CloudTranscriptionProviderRow
              provider="openrouter"
              name="OpenRouter Whisper"
              description="Creates captions online with your OpenRouter API key. The audio of your video is sent to OpenRouter."
              keyHint="OpenRouter API key from openrouter.ai"
              selected={activeEngine === "openrouter"}
              onSelect={() => selectEngine("openrouter")}
              models={CLOUD_WHISPER_MODELS}
              selectedModel={openrouterModel}
              onSelectModel={(id) => selectOpenrouterModel(id as CloudWhisperModel)}
            />
          </VStack>
        </SettingsCard>
        {deleteVocalsModal}
        {deleteModal}
      </>
    );
  }

  return (
    <>
      <SettingSection
        title="Transcription"
        description="Local speech-to-text for clip captions"
        defaultOpen={defaultOpen}
      >
        <VStack align="stretch" gap={3}>
          {vocalsControls}
          {model.showModelPanel && (
            <Text fontSize="xs" color={theme.text.muted}>
              {accordionStatusText(model.modelStatus, model.activeProvider)}
            </Text>
          )}
          {model.downloading && (
            <ClipperProgressBar
              label="Downloading model"
              value={model.downloadProgress}
              caption={formatDownloadCaption(model.downloadReceived, model.downloadTotal)}
            />
          )}
          {(model.showDownload || model.showDelete) && (
            <HStack gap={2} flexShrink={0} flexWrap="wrap">
              {model.showDownload && (
                <OutlinedActionButton
                  startIcon={<Download size={16} />}
                  onClick={() => void model.handleDownload()}
                  loading={model.downloading}
                  whiteSpace="nowrap"
                >
                  Download model
                </OutlinedActionButton>
              )}
              {model.showDelete && (
                <OutlinedActionButton
                  tone="danger"
                  startIcon={<Trash2 size={16} />}
                  onClick={onDeleteOpen}
                  whiteSpace="nowrap"
                >
                  Delete model
                </OutlinedActionButton>
              )}
            </HStack>
          )}
          {model.error && (
            <Text fontSize="xs" color="red.300">
              {model.error}
            </Text>
          )}
        </VStack>
      </SettingSection>
      {deleteVocalsModal}
      {deleteModal}
    </>
  );
};
