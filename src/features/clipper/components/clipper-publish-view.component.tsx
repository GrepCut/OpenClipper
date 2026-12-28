import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Box, Center, HStack, Text, VStack } from "@chakra-ui/react";
import { Copy } from "lucide-react";
import { AppLoader } from "../../../shared/components/app-loader.component";
import { OutlinedActionButton } from "../../../shared/components/buttons/outlined-action-button.component";
import { SecondaryMainTitle } from "../../../shared/fonts/secondary-main-title.font";
import { useTheme } from "../../../theme";
import { useAuth } from "../../../shared/hooks/use-auth.hook";
import { rememberAuthReturnPath } from "../../../shared/auth/auth-return-path.util";
import { appToast } from "../../../shared/utils/toast.service";
import { youtubeAuthService } from "../../../services/youtube-auth.service";
import {
  oauthFlowForPlatform,
  socialAuthService,
  type SocialPublishablePlatform,
} from "../../../services/social-auth.service";
import { useYoutubeStore } from "../../../stores/use-youtube-store.store";
import { useSocialStore } from "../../../stores/use-social-store.store";
import { refreshAllIntegrations } from "../../../stores/refresh-all-integrations.util";
import {
  buildMcpConfigSnippet,
  type ExportSocialFields,
} from "../persistence/clipper-export-social.util";
import {
  getOpenClipperMcpHttpUrl,
  getOpenClipperMcpPath,
  type ClipperExportMapItem,
} from "../persistence/clipper-export-db-api.util";
import { useClipperPublishExportDelete } from "../hooks/use-clipper-publish-export-delete.hook";
import { useClipperPublishMap } from "../hooks/use-clipper-publish-map.hook";
import { resolveExportMapItemMedia } from "../shared/clipper-publish-graph.util";
import { clipperTheme } from "../shared/theme.util";
import type { ClipperFormatResult } from "../shared/state.util";
import { ClipperPublishGraph } from "./clipper-publish-graph.component";
import { ClipperPublishDetailPanel } from "./clipper-publish-detail-panel.component";
import { ClipperPublishProjectPanel } from "./clipper-publish-project-panel.component";
import { ClipperPublishOwnerPanel } from "./clipper-publish-owner-panel.component";
import { ClipperPublishSplitLayout } from "./clipper-publish-split-layout.component";
import { ClipperSocialPublishDialog } from "./clipper-youtube-publish-dialog.component";
import {
  resolveOwnerPublishConnection,
  showOwnerPublishBlockedToast,
} from "../shared/resolve-owner-publish-connection.util";
import type { OwnerPublishConnectionResult } from "../shared/clipper-owner-channels.util";
import { blockedByPaywall, openPaywallForError } from "../../subscription/paywall.store";
import { PlanRequiredBanner } from "../../subscription/plan-required-banner.component";
import { publishErrorMessage } from "../shared/clipper-social-publish-record.util";
import { loadClipperSettings } from "../settings/settings-storage.util";
import { getFillMetadataAgentPrompt } from "../shared/clipper-fill-metadata-agent-prompt.util";

interface ClipperPublishViewProps {
  onOpenProjects: () => void;
}

export function ClipperPublishView({ onOpenProjects }: ClipperPublishViewProps) {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, token, isAuthenticated, sessionMode } = useAuth();
  const canUseAccountFeatures = Boolean(
    user && token && isAuthenticated && sessionMode === "online",
  );

  const {
    items,
    graphData,
    loading,
    mediaLoading,
    selection,
    selectedExportId,
    selectedProjectId,
    selectedOwnerId,
    selectedItem,
    selectedProject,
    selectedResult,
    selectNode,
    selectExport,
    refresh,
    updateItemPublishStatus,
  } = useClipperPublishMap();

  const [publishOpen, setPublishOpen] = useState(false);
  const [publishItem, setPublishItem] = useState<ClipperExportMapItem | null>(null);
  const [publishResult, setPublishResult] = useState<ClipperFormatResult | null>(null);
  const [publishLoadingExportId, setPublishLoadingExportId] = useState<string | null>(null);
  const openingPublishRef = useRef(false);
  const [publishingKeys, setPublishingKeys] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [publishConnection, setPublishConnection] = useState<OwnerPublishConnectionResult | null>(null);
  const [publishTargetPlatform, setPublishTargetPlatform] =
    useState<SocialPublishablePlatform>("youtube");
  const [mcpHttpUrl, setMcpHttpUrl] = useState("");
  const [mcpStdioPath, setMcpStdioPath] = useState("");

  const {
    connections: youtubeConnections,
    isConnected: isYoutubeConnected,
  } = useYoutubeStore();
  const socialPlatforms = useSocialStore((s) => s.platforms);

  useEffect(() => {
    if (!canUseAccountFeatures) return;
    void refreshAllIntegrations();
  }, [canUseAccountFeatures]);

  useEffect(() => {
    let cancelled = false;

    void Promise.allSettled([getOpenClipperMcpHttpUrl(), getOpenClipperMcpPath()]).then(
      ([httpUrl, stdioPath]) => {
        if (cancelled) return;
        setMcpHttpUrl(httpUrl.status === "fulfilled" ? httpUrl.value : "");
        setMcpStdioPath(stdioPath.status === "fulfilled" ? stdioPath.value : "");
        if (httpUrl.status === "rejected") {
          appToast.warning("Local HTTP server unavailable", String(httpUrl.reason));
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, []);

  const mcpConfigSnippet = useMemo(
    () =>
      buildMcpConfigSnippet({
        httpUrl: mcpHttpUrl || undefined,
        stdioPath: mcpStdioPath || undefined,
      }),
    [mcpHttpUrl, mcpStdioPath],
  );

  const handleCopyMcpConfig = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(mcpConfigSnippet);
      appToast.success("MCP config copied");
    } catch {
      appToast.error("Clipboard copy failed");
    }
  }, [mcpConfigSnippet]);

  const handleCopyFillMetadataAgentPrompt = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(getFillMetadataAgentPrompt(loadClipperSettings()));
      appToast.success("Agent prompt copied");
    } catch {
      appToast.error("Clipboard copy failed");
    }
  }, []);

  const publishPlatform: SocialPublishablePlatform = publishTargetPlatform;

  const { connected, accountLabel, accountConnections } = useMemo(() => {
    if (publishConnection) {
      return {
        connected: publishConnection.connected,
        accountLabel: publishConnection.accountLabel,
        accountConnections: publishConnection.accountConnections,
      };
    }
    if (publishPlatform === "youtube") {
      return {
        connected: isYoutubeConnected,
        accountLabel: youtubeConnections[0]?.displayName ?? null,
        accountConnections: youtubeConnections,
      };
    }
    const state = socialPlatforms[publishPlatform];
    return {
      connected: state?.connected ?? false,
      accountLabel: state?.displayName ?? null,
      accountConnections: state?.connections ?? [],
    };
  }, [
    publishConnection,
    publishPlatform,
    isYoutubeConnected,
    youtubeConnections,
    socialPlatforms,
  ]);

  const requestAccount = useCallback(() => {
    if (user && isAuthenticated) {
      appToast.error("Account offline", "Connect to the internet to publish clips.");
      return;
    }
    rememberAuthReturnPath(`${location.pathname}${location.search}${location.hash}`);
    navigate("/auth");
  }, [isAuthenticated, location.hash, location.pathname, location.search, navigate, user]);

  const handleRequestConnect = useCallback(
    (platform: SocialPublishablePlatform) => {
      if (!canUseAccountFeatures || blockedByPaywall(platform)) return;
      const flow = oauthFlowForPlatform(platform);
      const returnPath = `${location.pathname}?tab=publish`;
      const redirect =
        flow === "youtube"
          ? youtubeAuthService.redirectToYoutubeConnect(returnPath)
          : socialAuthService.redirectToConnect(flow, returnPath);
      redirect.catch((error: unknown) => {
        if (openPaywallForError(error, platform)) return;
        appToast.error("Could not start connection", publishErrorMessage(error, "Please try again."));
      });
    },
    [canUseAccountFeatures, location.pathname],
  );

  const markPublishing = useCallback((key: string, busy: boolean) => {
    setPublishingKeys((previous) => {
      if (busy === previous.has(key)) return previous;
      const next = new Set(previous);
      if (busy) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const handlePublishExport = useCallback(
    async (item: ClipperExportMapItem, platform: SocialPublishablePlatform) => {
      if (openingPublishRef.current || publishOpen) return;
      if (!canUseAccountFeatures) {
        requestAccount();
        return;
      }
      if (blockedByPaywall(platform)) return;
      if (!item.clipperOwnerId) {
        appToast.error("Owner required", "Assign an owner to this project before publishing.");
        return;
      }

      openingPublishRef.current = true;
      setPublishLoadingExportId(`${item.id}:${platform}`);
      try {
        const ownerConnection = await resolveOwnerPublishConnection({
          ownerId: item.clipperOwnerId,
          platform,
          youtubeConnections,
          socialPlatforms,
        });
        if (!ownerConnection || showOwnerPublishBlockedToast(platform, ownerConnection)) {
          return;
        }

        const result = await resolveExportMapItemMedia(item);
        if (result.isMissing) {
          appToast.error("Export missing", "The export file was not found on disk.");
          return;
        }
        setPublishTargetPlatform(platform);
        setPublishConnection(ownerConnection);
        setPublishItem(item);
        setPublishResult(result);
        setPublishOpen(true);
      } finally {
        openingPublishRef.current = false;
        setPublishLoadingExportId(null);
      }
    },
    [canUseAccountFeatures, publishOpen, requestAccount, socialPlatforms, youtubeConnections],
  );

  const handlePublishDialogClose = useCallback(() => {
    if (publishItem) markPublishing(`${publishItem.id}:${publishPlatform}`, false);
    setPublishOpen(false);
    setPublishItem(null);
    setPublishResult(null);
    setPublishConnection(null);
    setPublishTargetPlatform("youtube");
    void refresh();
  }, [markPublishing, publishItem, publishPlatform, refresh]);

  const handleMetadataSaved = useCallback(
    (_exportId: string, _fields: ExportSocialFields) => {
      void refresh();
    },
    [refresh],
  );

  const handleExportDeleted = useCallback(() => {
    selectNode(null);
  }, [selectNode]);

  const { deleteConfirmArmed, disarmDeleteConfirm, executeDelete } = useClipperPublishExportDelete({
    item: selection.kind === "export" ? selectedItem : null,
    canDelete: Boolean(selectedItem),
    onDeleted: handleExportDeleted,
  });

  const handleBackToProject = useCallback(() => {
    if (!selectedItem) return;
    selectNode(`project:${selectedItem.projectId}`, "project");
  }, [selectNode, selectedItem]);

  return (
    <VStack align="stretch" gap={6} flex="1" minH={0}>
      <HStack justify="space-between" align="center" flexWrap="wrap" gap={3} flexShrink={0}>
        <SecondaryMainTitle
          fontSize={{ base: "2xl", md: "3xl" }}
          fontWeight="bold"
          color={theme.text.primary}
        >
          Publish map
        </SecondaryMainTitle>
        <HStack gap={2} flexWrap="wrap">
          <OutlinedActionButton
            startIcon={<Copy size={16} />}
            onClick={() => void handleCopyFillMetadataAgentPrompt()}
            whiteSpace="nowrap"
          >
            Copy &quot;fill all metadata&quot; agent prompt
          </OutlinedActionButton>
          <OutlinedActionButton
            startIcon={<Copy size={16} />}
            onClick={() => void handleCopyMcpConfig()}
            whiteSpace="nowrap"
          >
            Copy MCP config
          </OutlinedActionButton>
        </HStack>
      </HStack>

      {canUseAccountFeatures ? <PlanRequiredBanner /> : null}

      {loading && items.length === 0 ? (
        <Center py={16} flex="1">
          <AppLoader />
        </Center>
      ) : items.length === 0 ? (
        <Box
          p={10}
          borderRadius="2xl"
          border="1px dashed"
          borderColor={theme.dashboard.border}
          textAlign="center"
          bg={theme.background.card}
        >
          <Text color={theme.text.primary} fontWeight="semibold" mb={2}>
            No exports yet
          </Text>
          <Text color={theme.text.muted}>
            Export clips from a project session to see them on the publish map.
          </Text>
          <OutlinedActionButton
            mt={4}
            bg={clipperTheme.accent}
            borderColor="transparent"
            color="white"
            _hover={{ filter: "brightness(1.08)" }}
            onClick={onOpenProjects}
          >
            Go to projects
          </OutlinedActionButton>
        </Box>
      ) : (
        <ClipperPublishSplitLayout
          graph={
            <ClipperPublishGraph
              graphData={graphData}
              items={items}
              selectedExportId={selectedExportId}
              selectedProjectId={selectedProjectId}
              selectedOwnerId={selectedOwnerId}
              onNodeClick={selectNode}
              deleteConfirmArmed={deleteConfirmArmed}
              onCancelDeleteConfirm={disarmDeleteConfirm}
              connectedSplit
            />
          }
          detail={
            selection.kind === "export" ? (
              <ClipperPublishDetailPanel
                item={selectedItem}
                result={selectedResult}
                mediaLoading={mediaLoading}
                onMetadataSaved={handleMetadataSaved}
                onDeleteExport={executeDelete}
                onDeleteInteractionStart={disarmDeleteConfirm}
                onBack={handleBackToProject}
                connectedSplit
              />
            ) : selection.kind === "owner" ? (
              <ClipperPublishOwnerPanel
                ownerId={selectedOwnerId}
                connectedSplit
              />
            ) : (
              <ClipperPublishProjectPanel
                project={selectedProject}
                canPublish={canUseAccountFeatures}
                publishLoadingExportId={publishLoadingExportId}
                publishingKeys={publishingKeys}
                onPublishExport={(item, platform) => void handlePublishExport(item, platform)}
                onSelectExport={selectExport}
                connectedSplit
              />
            )
          }
        />
      )}

      <ClipperSocialPublishDialog
        isOpen={publishOpen}
        onClose={handlePublishDialogClose}
        projectId={publishItem?.projectId ?? ""}
        result={publishResult}
        sourceFileName={publishItem?.projectName ?? null}
        defaultConnected={connected}
        accountLabel={accountLabel}
        accountConnections={accountConnections}
        ownerChannelLabel={publishConnection?.ownerChannelLabel ?? null}
        publishPlatform={publishPlatform}
        onRequestConnect={handleRequestConnect}
        onPublishStart={() => {
          if (publishItem) markPublishing(`${publishItem.id}:${publishPlatform}`, true);
        }}
        onPublishError={() => {
          if (publishItem) markPublishing(`${publishItem.id}:${publishPlatform}`, false);
        }}
        onPublishComplete={(record) => {
          updateItemPublishStatus(record.exportId, record);
          if (record.status !== "pending") {
            markPublishing(`${record.exportId}:${record.platform}`, false);
          }
        }}
      />
    </VStack>
  );
}
