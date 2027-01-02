import {
  DEFAULT_CAPTION_PRESET_ID,
  normalizeCaptionPresetId,
  type ClipperCaptionPresetId,
} from "../lib/captions/caption-presets.util";
import { clamp } from '../lib/math.util';
import {
  DEFAULT_CLOUD_WHISPER_MODEL,
  isCloudWhisperModel,
  type CloudWhisperModel,
} from "../../../services/cloud-whisper-models.util";
import { migrateEnabledFormatIds } from "../shared/formats.util";
import {
  DEFAULT_CLIPPER_BRANDING_SETTINGS,
  mergeClipperBrandingSettings,
  type ClipperBrandingSettings,
} from "./branding-settings.util";
import {
  DEFAULT_CLIPPER_PARTS_OVERLAY_SETTINGS,
  mergeClipperPartsOverlaySettings,
  type ClipperPartsOverlaySettings,
} from "./parts-overlay-settings.util";

export type ClipperQualityPreset = "draft" | "standard" | "high";
export type ClipperResolutionCap = "source" | "1080p" | "720p";
export type ClipperCaptionPosition = "top" | "center" | "bottom";
export type ClipperCaptionSize = "extra-small" | "small" | "medium" | "large";
export type ClipperTranscriptionEngine =
  | "parakeet"
  | "whisper"
  | "groq"
  | "openrouter";

export const CLIPPER_TRANSCRIPTION_ENGINES = [
  "parakeet",
  "whisper",
  "groq",
  "openrouter",
] as const satisfies readonly ClipperTranscriptionEngine[];

export function isClipperTranscriptionEngine(
  value: unknown,
): value is ClipperTranscriptionEngine {
  return (
    typeof value === "string" &&
    (CLIPPER_TRANSCRIPTION_ENGINES as readonly string[]).includes(value)
  );
}

export interface ClipperCaptionSettings {
  enabled: boolean;
  presetId: ClipperCaptionPresetId;
  position: ClipperCaptionPosition;
  size: ClipperCaptionSize;
  wordsPerGroup: number;
}

export interface ClipperFormatSettings {
  enabledFormatIds: string[];
  quality: ClipperQualityPreset;
  resolutionCap: ClipperResolutionCap;
  /** May reference {name} and {platform}. */
  filenameTemplate: string;
  /** Render queue leaves out formats already exported from identical render inputs. */
  skipExisting: boolean;
}

export interface ClipperAudioSettings {
  mute: boolean;
  fadeInSec: number;
  fadeOutSec: number;
  normalize: boolean;
  normalizePreset: string;
  peakCeiling: number;
}

export type ClipperIsolateVocalsMode = "on" | "off";

export interface ClipperTranscriptionSettings {
  engine: ClipperTranscriptionEngine;
  isolateVocals: ClipperIsolateVocalsMode;
  /** Model used when the Groq engine is active. */
  groqModel: CloudWhisperModel;
  /** Model used when the OpenRouter engine is active. */
  openrouterModel: CloudWhisperModel;
}

export interface ClipperPublishSettings {
  /** Custom agent prompt for MCP fill-metadata workflow. Empty = built-in default. */
  fillMetadataAgentPrompt: string;
}

export interface ClipperSettings {
  captions: ClipperCaptionSettings;
  branding: ClipperBrandingSettings;
  partsOverlay: ClipperPartsOverlaySettings;
  formats: ClipperFormatSettings;
  audio: ClipperAudioSettings;
  transcription: ClipperTranscriptionSettings;
  publish: ClipperPublishSettings;
  /** Last duration preset picked on the trim-select stage, remembered across uploads. */
  lastDurationPresetSec: number;
}

export const CLIPPER_DURATION_PRESETS: { label: string; seconds: number }[] = [
  { label: "15s", seconds: 15 },
  { label: "30s", seconds: 30 },
  { label: "45s", seconds: 45 },
  { label: "60s", seconds: 60 },
  { label: "90s", seconds: 90 },
  { label: "3min", seconds: 180 },
];

export const CLIPPER_MIN_CLIP_SECONDS = 3;

export const DEFAULT_CLIPPER_SETTINGS: ClipperSettings = {
  captions: {
    enabled: true,
    presetId: DEFAULT_CAPTION_PRESET_ID,
    position: "bottom",
    size: "extra-small",
    wordsPerGroup: 4,
  },
  branding: DEFAULT_CLIPPER_BRANDING_SETTINGS,
  partsOverlay: DEFAULT_CLIPPER_PARTS_OVERLAY_SETTINGS,
  formats: {
    enabledFormatIds: ["vertical-short", "vertical-reels", "instagram-portrait"],
    quality: "standard",
    resolutionCap: "source",
    filenameTemplate: "{name}-clip-{clip}-{platform}",
    skipExisting: true,
  },
  audio: {
    mute: false,
    fadeInSec: 0,
    fadeOutSec: 0,
    normalize: false,
    normalizePreset: "streaming",
    peakCeiling: -1,
  },
  transcription: {
    engine: "parakeet",
    isolateVocals: "on",
    groqModel: DEFAULT_CLOUD_WHISPER_MODEL,
    openrouterModel: DEFAULT_CLOUD_WHISPER_MODEL,
  },
  publish: {
    fillMetadataAgentPrompt: "",
  },
  lastDurationPresetSec: 60,
};

export function clampFadeSeconds(value: number): number {
  return clamp(value, 0, 10);
}

export function clampPeakCeiling(value: number): number {
  return clamp(value, -6, 0);
}

export function clampDurationSeconds(value: number, sourceDuration: number): number {
  return clamp(value, CLIPPER_MIN_CLIP_SECONDS, Math.max(CLIPPER_MIN_CLIP_SECONDS, sourceDuration));
}

/** Shallow-per-group merge so a partial/older stored shape can't crash on new fields. */
export function mergeClipperSettings(
  base: ClipperSettings,
  partial: Partial<ClipperSettings> | null | undefined,
): ClipperSettings {
  if (!partial) return base;
  const partialCaptions = partial.captions as
    | Partial<ClipperCaptionSettings>
    | undefined;
  return {
    captions: {
      enabled:
        typeof partialCaptions?.enabled === "boolean"
          ? partialCaptions.enabled
          : base.captions.enabled,
      presetId: normalizeCaptionPresetId(
        partialCaptions?.presetId,
        base.captions.presetId,
      ),
      position:
        partialCaptions?.position === "top" ||
        partialCaptions?.position === "center" ||
        partialCaptions?.position === "bottom"
          ? partialCaptions.position
          : base.captions.position,
      size:
        partialCaptions?.size === "extra-small" ||
        partialCaptions?.size === "small" ||
        partialCaptions?.size === "medium" ||
        partialCaptions?.size === "large"
          ? partialCaptions.size
          : base.captions.size,
      wordsPerGroup:
        typeof partialCaptions?.wordsPerGroup === "number"
          ? clamp(Math.round(partialCaptions.wordsPerGroup), 1, 5)
          : base.captions.wordsPerGroup,
    },
    formats: (() => {
      const mergedFormats = { ...base.formats, ...partial.formats };
      return {
        ...mergedFormats,
        enabledFormatIds: migrateEnabledFormatIds(
          Array.isArray(mergedFormats.enabledFormatIds) &&
            mergedFormats.enabledFormatIds.length > 0
            ? mergedFormats.enabledFormatIds
            : base.formats.enabledFormatIds,
        ),
        skipExisting:
          typeof mergedFormats.skipExisting === "boolean"
            ? mergedFormats.skipExisting
            : base.formats.skipExisting,
      };
    })(),
    audio: { ...base.audio, ...partial.audio },
    transcription: {
      engine: isClipperTranscriptionEngine(partial.transcription?.engine)
        ? partial.transcription.engine
        : base.transcription.engine,
      isolateVocals:
        partial.transcription?.isolateVocals === "on" ||
        partial.transcription?.isolateVocals === "off"
          ? partial.transcription.isolateVocals
          : base.transcription.isolateVocals,
      groqModel: isCloudWhisperModel(partial.transcription?.groqModel)
        ? partial.transcription.groqModel
        : base.transcription.groqModel,
      openrouterModel: isCloudWhisperModel(partial.transcription?.openrouterModel)
        ? partial.transcription.openrouterModel
        : base.transcription.openrouterModel,
    },
    publish: {
      fillMetadataAgentPrompt:
        typeof partial.publish?.fillMetadataAgentPrompt === "string"
          ? partial.publish.fillMetadataAgentPrompt
          : base.publish.fillMetadataAgentPrompt,
    },
    branding: mergeClipperBrandingSettings(base.branding, partial.branding),
    partsOverlay: mergeClipperPartsOverlaySettings(base.partsOverlay, partial.partsOverlay),
    lastDurationPresetSec: partial.lastDurationPresetSec ?? base.lastDurationPresetSec,
  };
}
