import React, { useCallback, useEffect, useState } from "react";
import { Box, HStack, Text, VStack } from "@chakra-ui/react";
import { colors, useTheme } from "../../../theme";
import { youtubeAuthService } from "../../../services/youtube-auth.service";
import { socialAuthService } from "../../../services/social-auth.service";
import type {
  MetaTargetsResponse,
  SocialConnectionSummary,
  SocialOAuthFlow,
  SocialPublishablePlatform,
} from "../../../services/types/social-auth.types";
import { useYoutubeStore } from "../../../stores/use-youtube-store.store";
import { useSocialStore } from "../../../stores/use-social-store.store";
import { refreshAllIntegrations } from "../../../stores/refresh-all-integrations.util";
import { SecondaryMainTitle } from "../../../shared/fonts/secondary-main-title.font";
import { OutlinedActionButton } from "../../../shared/components/buttons/outlined-action-button.component";
import { StyledModal } from "../../../shared/components/styled-modal.component";
import { appToast } from "../../../shared/utils/toast.service";
import { useAuth } from "../../../shared/hooks/use-auth.hook";
import { AppLoader } from "../../../shared/components/app-loader.component";
import { useLocation, useNavigate } from "react-router-dom";
import { rememberAuthReturnPath } from "../../../shared/auth/auth-return-path.util";
import { blockedByPaywall, openPaywallForError } from "../../subscription/paywall.store";
import { PlanLockIcon } from "../../subscription/plan-lock-icon.component";
import { PlanRequiredBanner } from "../../subscription/plan-required-banner.component";
import {
  canPublishTo,
  isComingSoonPlatform,
  platformForOAuthFlow,
} from "../../subscription/publishing-access.util";
import { publishErrorMessage } from "../shared/clipper-social-publish-record.util";
import { ClipperPlatformIcon } from "./clipper-platform-icon.component";

const INTEGRATIONS_RETURN_PATH = "/clipper?tab=integrations";

const isComingSoonFlow = (flow: SocialOAuthFlow) =>
  isComingSoonPlatform(platformForOAuthFlow(flow));

interface PlatformIntegrationSectionProps {
  name: string;
  icon: React.ReactNode;
  subtitle?: string;
  connections: SocialConnectionSummary[];
  isChecking: boolean;
  onConnect: () => void;
  isConnecting?: boolean;
  onDisconnect: (connectionId: string) => void;
  disconnectingConnectionId?: string | null;
  comingSoon?: boolean;
  /** The plan lacks this platform, so connecting opens the plans. */
  locked?: boolean;
}

function PlatformIntegrationSection({
  name,
  icon,
  subtitle,
  connections,
  isChecking,
  onConnect,
  isConnecting = false,
  onDisconnect,
  disconnectingConnectionId,
  comingSoon = false,
  locked = false,
}: PlatformIntegrationSectionProps) {
  const { theme, mode } = useTheme();
  const rowBg = mode === "dark" ? theme.background.card : "gray.50";

  return (
    <Box
      bg={rowBg}
      borderRadius="2xl"
      p={{ base: 4, md: 5 }}
      opacity={comingSoon ? 0.5 : 1}
      filter={comingSoon ? "grayscale(1)" : undefined}
      transition="opacity 0.2s, filter 0.2s"
    >
      <VStack align="stretch" gap={3}>
        <HStack justify="space-between" align="center" gap={4}>
          <HStack gap={3} minW={0} flex={1}>
            <Box flexShrink={0} color={theme.text.muted}>
              {icon}
            </Box>
            <VStack align="start" gap={0.5} minW={0}>
              <Text fontWeight="semibold" color={comingSoon ? theme.text.muted : theme.text.primary}>
                {name}
              </Text>
              {subtitle ? (
                <Text fontSize="sm" color={theme.text.muted}>
                  {subtitle}
                </Text>
              ) : null}
            </VStack>
          </HStack>
          <HStack gap={2} flexShrink={0}>
            {comingSoon ? (
              <Box
                px={2.5}
                py={0.5}
                borderRadius="full"
                border="1px solid"
                borderColor={theme.dashboard.border}
                bg={mode === "dark" ? theme.surface.active : "gray.100"}
                color={theme.text.muted}
                fontSize="xs"
                fontWeight="semibold"
                whiteSpace="nowrap"
              >
                Coming soon
              </Box>
            ) : null}
            <OutlinedActionButton
              loading={isConnecting}
              onClick={onConnect}
              whiteSpace="nowrap"
              disabled={comingSoon}
              startIcon={
                locked && !comingSoon ? <PlanLockIcon /> : undefined
              }
            >
              Add account
            </OutlinedActionButton>
          </HStack>
        </HStack>

        {comingSoon && connections.length === 0 ? null : isChecking ? (
          <Text fontSize="sm" color={theme.text.muted}>
            Checking connected accounts…
          </Text>
        ) : connections.length === 0 ? (
          <Text fontSize="sm" color={theme.text.muted}>
            No accounts connected yet.
          </Text>
        ) : (
          <VStack align="stretch" gap={2}>
            {connections.map((connection) => (
              <HStack
                key={connection.id}
                justify="space-between"
                align="center"
                gap={3}
                p={3}
                borderRadius="xl"
                border="1px solid"
                borderColor={theme.dashboard.border}
              >
                <VStack align="start" gap={0} minW={0}>
                  <Text fontSize="sm" fontWeight="semibold" color={theme.text.primary} lineClamp={1}>
                    {connection.displayName || connection.externalAccountId || "Connected account"}
                  </Text>
                  {connection.googleEmail || connection.externalAccountId ? (
                    <Text fontSize="xs" color={theme.text.muted} lineClamp={1}>
                      {connection.googleEmail ?? connection.externalAccountId}
                    </Text>
                  ) : null}
                </VStack>
                <HStack gap={2} flexShrink={0}>
                  <Box
                    px={2.5}
                    py={0.5}
                    borderRadius="full"
                    bg={mode === "dark" ? theme.brand.purpleSoftAlpha12 : theme.brand.toggleActiveBg}
                    color={colors.purple.medium}
                    fontSize="xs"
                    fontWeight="semibold"
                    whiteSpace="nowrap"
                  >
                    Active
                  </Box>
                  <OutlinedActionButton
                    tone="danger"
                    loading={disconnectingConnectionId === connection.id}
                    onClick={() => onDisconnect(connection.id)}
                    whiteSpace="nowrap"
                  >
                    Disconnect
                  </OutlinedActionButton>
                </HStack>
              </HStack>
            ))}
          </VStack>
        )}
      </VStack>
    </Box>
  );
}

const AuthenticatedClipperIntegrationsView: React.FC = () => {
  const { theme } = useTheme();
  const {
    connections: youtubeConnections,
    isChecking: isYoutubeChecking,
    refreshStatus: refreshYoutubeStatus,
  } = useYoutubeStore();
  const socialPlatforms = useSocialStore((s) => s.platforms);
  const xPublishing = useSocialStore((s) => s.xPublishing);
  const socialPublishing = useSocialStore((s) => s.socialPublishing);
  const isLocked = (platform: SocialPublishablePlatform) =>
    !canPublishTo({ socialPublishing, xPublishing }, platform);

  const [isYoutubeConnecting, setIsYoutubeConnecting] = useState(false);
  const [connectingFlow, setConnectingFlow] = useState<SocialOAuthFlow | null>(null);
  const [disconnectingConnectionId, setDisconnectingConnectionId] = useState<string | null>(null);
  const [metaTargets, setMetaTargets] = useState<MetaTargetsResponse | null>(null);
  const [selectedMetaPageId, setSelectedMetaPageId] = useState<string | null>(null);
  const [isSavingMetaTarget, setIsSavingMetaTarget] = useState(false);

  const applyMetaTargets = useCallback((targets: MetaTargetsResponse | null) => {
    if (!targets) {
      setMetaTargets(null);
      return;
    }
    setMetaTargets(targets);
    setSelectedMetaPageId((current) =>
      current && targets.targets.some((target) => target.id === current)
        ? current
        : targets.targets[0]?.id ?? null,
    );
  }, []);

  useEffect(() => {
    void (async () => {
      const targets = await refreshAllIntegrations();
      if (targets) applyMetaTargets(targets);
    })();
  }, [applyMetaTargets]);

  const handleConnectYoutube = useCallback(() => {
    if (blockedByPaywall("youtube")) return;
    setIsYoutubeConnecting(true);
    void youtubeAuthService
      .redirectToYoutubeConnect(INTEGRATIONS_RETURN_PATH)
      .catch((error: unknown) => {
        if (openPaywallForError(error, "youtube")) return;
        appToast.error("Could not open YouTube", publishErrorMessage(error, "Please try again."));
      })
      .finally(() => {
        setIsYoutubeConnecting(false);
      });
  }, []);

  const handleConnectSocial = useCallback((flow: SocialOAuthFlow) => {
    if (isComingSoonFlow(flow)) return;
    const platform = platformForOAuthFlow(flow);
    if (blockedByPaywall(platform)) return;
    setConnectingFlow(flow);
    void socialAuthService
      .redirectToConnect(flow, INTEGRATIONS_RETURN_PATH)
      .catch((error: unknown) => {
        if (openPaywallForError(error, platform)) return;
        appToast.error("Could not start connection", publishErrorMessage(error, "Please try again."));
      })
      .finally(() => {
        setConnectingFlow(null);
      });
  }, []);

  const handleDisconnectYoutube = useCallback((connectionId: string) => {
    setDisconnectingConnectionId(connectionId);
    void youtubeAuthService
      .disconnectYoutube(connectionId)
      .then(() => refreshYoutubeStatus())
      .then(() => appToast.success("YouTube disconnected"))
      .catch((error: unknown) => {
        appToast.error(
          "Could not disconnect YouTube",
          error instanceof Error ? error.message : "Please try again.",
        );
      })
      .finally(() => {
        setDisconnectingConnectionId(null);
      });
  }, [refreshYoutubeStatus]);

  const handleDisconnectSocial = useCallback(
    (platform: SocialPublishablePlatform, connectionId: string) => {
      setDisconnectingConnectionId(connectionId);
      void socialAuthService
        .disconnect(platform, connectionId)
        .then(async () => {
          await refreshAllIntegrations();
          appToast.success("Disconnected");
        })
        .catch((error: unknown) => {
          appToast.error(
            "Could not disconnect",
            error instanceof Error ? error.message : "Please try again.",
          );
        })
        .finally(() => {
          setDisconnectingConnectionId(null);
        });
    },
    [],
  );

  const handleSelectMetaTarget = useCallback(() => {
    if (!selectedMetaPageId || isSavingMetaTarget) return;
    setIsSavingMetaTarget(true);
    void socialAuthService
      .selectMetaTarget(selectedMetaPageId, metaTargets?.metaConnectionId ?? undefined)
      .then(async () => {
        const targets = await refreshAllIntegrations();
        if (targets) applyMetaTargets(targets);
        appToast.success("Facebook Page connected");
      })
      .catch((error: unknown) => {
        appToast.error(
          "Could not select Facebook Page",
          error instanceof Error ? error.message : "Please try again.",
        );
      })
      .finally(() => setIsSavingMetaTarget(false));
  }, [applyMetaTargets, isSavingMetaTarget, metaTargets?.metaConnectionId, selectedMetaPageId]);

  const isMetaComingSoon = isComingSoonFlow("meta");

  const fb = socialPlatforms.facebook;
  const ig = socialPlatforms.instagram;
  const thr = socialPlatforms.threads;
  const tt = socialPlatforms.tiktok;
  const x = socialPlatforms.x;

  return (
    <VStack align="stretch" gap={8} w="full">
      <VStack align="start" gap={2} w="full">
        <SecondaryMainTitle
          fontSize={{ base: "2xl", md: "3xl" }}
          fontWeight="bold"
          color={theme.text.primary}
        >
          Integrations
        </SecondaryMainTitle>
        <Text color={theme.text.muted}>
          Connect multiple accounts per platform. Publishing lets you choose which linked account to use.
        </Text>
      </VStack>

      <PlanRequiredBanner />

      <VStack align="stretch" gap={3}>
        <PlatformIntegrationSection
          name="YouTube"
          icon={<ClipperPlatformIcon platform="youtube" size={20} />}
          subtitle="Each Google account or Brand Account is a separate connection."
          connections={youtubeConnections}
          isChecking={isYoutubeChecking}
          onConnect={handleConnectYoutube}
          isConnecting={isYoutubeConnecting}
          locked={isLocked("youtube")}
          onDisconnect={handleDisconnectYoutube}
          disconnectingConnectionId={disconnectingConnectionId}
        />
        <PlatformIntegrationSection
          name="TikTok"
          icon={<ClipperPlatformIcon platform="tiktok" size={20} />}
          subtitle="Connect a TikTok account to publish clips directly from exports."
          connections={tt.connections}
          isChecking={tt.isChecking}
          onConnect={() => handleConnectSocial("tiktok")}
          isConnecting={connectingFlow === "tiktok"}
          locked={isLocked("tiktok")}
          onDisconnect={(connectionId) => handleDisconnectSocial("tiktok", connectionId)}
          disconnectingConnectionId={disconnectingConnectionId}
        />
        <PlatformIntegrationSection
          name="X"
          icon={<ClipperPlatformIcon platform="twitter" size={20} />}
          subtitle={
            xPublishing
              ? `Each post costs ${xPublishing.creditsPerPost} AI credits.`
              : undefined
          }
          connections={x.connections}
          isChecking={x.isChecking}
          onConnect={() => handleConnectSocial("x")}
          isConnecting={connectingFlow === "x"}
          onDisconnect={(connectionId) => handleDisconnectSocial("x", connectionId)}
          disconnectingConnectionId={disconnectingConnectionId}
          comingSoon={isComingSoonFlow("x")}
          locked={isLocked("x")}
        />
        <PlatformIntegrationSection
          name="Facebook"
          icon={<ClipperPlatformIcon platform="facebook" size={20} />}
          subtitle="Each Meta OAuth flow can add one Facebook Page."
          connections={fb.connections}
          isChecking={fb.isChecking}
          onConnect={() => handleConnectSocial("meta")}
          isConnecting={connectingFlow === "meta"}
          onDisconnect={(connectionId) => handleDisconnectSocial("facebook", connectionId)}
          disconnectingConnectionId={disconnectingConnectionId}
          comingSoon={isComingSoonFlow("meta")}
        />
        <PlatformIntegrationSection
          name="Instagram"
          icon={<ClipperPlatformIcon platform="instagram" size={20} />}
          subtitle="Instagram Business or Creator accounts via Instagram Login."
          connections={ig.connections}
          isChecking={ig.isChecking}
          onConnect={() => handleConnectSocial("instagram")}
          isConnecting={connectingFlow === "instagram"}
          onDisconnect={(connectionId) => handleDisconnectSocial("instagram", connectionId)}
          disconnectingConnectionId={disconnectingConnectionId}
          comingSoon={isComingSoonFlow("instagram")}
        />
        <PlatformIntegrationSection
          name="Threads"
          icon={<ClipperPlatformIcon platform="threads" size={20} />}
          subtitle="Connect a Threads account to publish vertical clips directly from exports."
          connections={thr.connections}
          isChecking={thr.isChecking}
          onConnect={() => handleConnectSocial("threads")}
          isConnecting={connectingFlow === "threads"}
          onDisconnect={(connectionId) => handleDisconnectSocial("threads", connectionId)}
          disconnectingConnectionId={disconnectingConnectionId}
          comingSoon={isComingSoonFlow("threads")}
        />
      </VStack>

      <StyledModal
        isOpen={metaTargets?.selectionRequired === true && !isMetaComingSoon}
        onClose={() => setMetaTargets(null)}
        title="Choose your Facebook Page"
        size="md"
        isLoading={isSavingMetaTarget}
        closeOnOverlayClick={!isSavingMetaTarget}
        onFormSubmit={handleSelectMetaTarget}
      >
        <VStack align="stretch" gap={3}>
          <Text fontSize="sm" color={theme.text.muted}>
            {metaTargets?.profileName
              ? `Choose the Facebook Page to add for ${metaTargets.profileName}.`
              : "Choose the Facebook Page to add for publishing."}
          </Text>
          {(metaTargets?.targets ?? []).map((target) => {
            const selected = target.id === selectedMetaPageId;
            return (
              <Box
                key={target.id}
                asChild
                w="full"
                cursor="pointer"
                textAlign="left"
                p={4}
                borderRadius="xl"
                border="1px solid"
                borderColor={selected ? colors.purple.medium : theme.dashboard.border}
                bg={selected ? theme.brand.purpleSoftAlpha12 : theme.background.card}
                pointerEvents={isSavingMetaTarget ? "none" : undefined}
                opacity={isSavingMetaTarget ? 0.65 : 1}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (isSavingMetaTarget) return;
                    setSelectedMetaPageId(target.id);
                  }}
                  aria-disabled={isSavingMetaTarget || undefined}
                >
                  <Text fontWeight="semibold" color={theme.text.primary}>
                    {target.name}
                  </Text>
                  <Text mt={1} fontSize="sm" color={theme.text.muted}>
                    {target.instagramUserId
                      ? "Instagram Business/Creator account linked"
                      : "Facebook only, no linked Instagram Business account"}
                  </Text>
                </button>
              </Box>
            );
          })}
          <OutlinedActionButton
            type="submit"
            width="100%"
            justifyContent="center"
            loading={isSavingMetaTarget}
            disabled={!selectedMetaPageId}
          >
            Add selected Page
          </OutlinedActionButton>
        </VStack>
      </StyledModal>
    </VStack>
  );
};

export const ClipperIntegrationsView: React.FC = () => {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, token, isAuthenticated, hasTriedInit, isLoading, sessionMode } = useAuth();

  if (!hasTriedInit || isLoading) {
    return (
      <Box minH="260px">
        <AppLoader message="Checking account…" />
      </Box>
    );
  }

  const online = Boolean(user && token && isAuthenticated && sessionMode === "online");
  if (!online) {
    const guest = !user || !isAuthenticated;
    return (
      <VStack align="stretch" gap={6} w="full">
        <SecondaryMainTitle fontSize={{ base: "2xl", md: "3xl" }} color={theme.text.primary}>
          Integrations
        </SecondaryMainTitle>
        <Box
          w="full"
          p={6}
          borderRadius="2xl"
          border="1px solid"
          borderColor={theme.dashboard.border}
          bg={theme.background.card}
        >
          <HStack justify="space-between" align="center" gap={4} flexWrap="wrap">
            <VStack align="start" gap={2} flex={1} minW={0}>
              <Text color={theme.text.primary} fontWeight="semibold">
                {guest ? "Log in to use integrations" : "Integrations are unavailable offline"}
              </Text>
              <Text color={theme.text.muted}>
                Local projects, editing and export to disk remain available without an account.
              </Text>
            </VStack>
            {guest ? (
              <OutlinedActionButton
                flexShrink={0}
                onClick={() => {
                  rememberAuthReturnPath(`${location.pathname}${location.search}${location.hash}`);
                  navigate("/auth");
                }}
              >
                Log in
              </OutlinedActionButton>
            ) : null}
          </HStack>
        </Box>
      </VStack>
    );
  }

  return <AuthenticatedClipperIntegrationsView />;
};
