import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Box,
  Button,
  Center,
  HStack,
  Image,
  Text,
  VStack,
  useDisclosure,
} from "@chakra-ui/react";
import { FolderOpen, Github, Plus } from "lucide-react";
import { asset } from "../../../shared/utils/asset.util";
import { isTauri } from "../../../shared/utils/platform.util";
import { appToast } from "../../../shared/utils/toast.service";
import { AppLoader } from "../../../shared/components/app-loader.component";
import { projectsService, type Project } from "../../../services/projects.service";
import { ClipperLayout, type ClipperLayoutBackLink } from "../components/clipper-layout.component";
import { ClipperProjectListRow } from "../components/clipper-project-list-row.component";
import {
  ClipperHomeNavToggle,
  type ClipperHomeTab,
} from "../components/clipper-home-nav-toggle.component";
import { ClipperIntegrationsView } from "../components/clipper-integrations-view.component";
import { ClipperHomeSettingsView } from "../components/clipper-home-settings-view.component";
import { ClipperHomeMcpView } from "../components/clipper-home-mcp-view.component";
import { ClipperPublishView } from "../components/clipper-publish-view.component";
import { ClipperOwnersView } from "../components/clipper-owners-view.component";
import { CreateClipperProjectModal } from "./create-clipper-project-modal.component";
import { ClipperTauriGate } from "./clipper-tauri-gate.component";
import { ClipperFirstRunSetup } from "../components/clipper-first-run-setup.component";
import { openClipperProjectsDir } from "../persistence/project-data-files.util";
import { ProjectsPagination } from "../components/projects-pagination.component";
import { useClipperSetupReadiness } from "../hooks/use-clipper-setup-readiness.hook";
import { useTheme } from "../../../theme";
import { OutlinedActionButton } from "../../../shared/components/buttons/outlined-action-button.component";
import { SecondaryMainTitle } from "../../../shared/fonts/secondary-main-title.font";

const ITEMS_PER_PAGE = 10;
const COMMUNITY_LINKS = [
  {
    label: "Discord",
    href: "https://grepcut.com/discord",
    icon: <Image src={asset("/clipper/discord.svg")} boxSize="16px" alt="" />,
  },
  {
    label: "GitHub",
    href: "https://github.com/GrepCut/OpenClipper",
    icon: <Github size={16} aria-hidden="true" />,
  },
];

export function ClipperHomePage() {
  const { theme } = useTheme();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<ClipperHomeTab>("projects");
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [total, setTotal] = useState(0);
  const { open: isCreateOpen, onOpen: onCreateOpen, onClose: onCreateClose } = useDisclosure();
  const [ownersBackLink, setOwnersBackLink] = useState<ClipperLayoutBackLink | null>(null);
  const setup = useClipperSetupReadiness();
  const canCreateProject = projects.length > 0 || setup.setupReady;
  const refreshSetup = setup.refresh;
  const previousTabRef = useRef(activeTab);

  useEffect(() => {
    if (activeTab !== "owners") {
      setOwnersBackLink(null);
    }
  }, [activeTab]);

  useEffect(() => {
    const previousTab = previousTabRef.current;
    previousTabRef.current = activeTab;
    if (activeTab === "projects" && previousTab !== "projects") void refreshSetup();
  }, [activeTab, refreshSetup]);

  useEffect(() => {
    const requested = searchParams.get("tab");
    if (
      requested !== "integrations" &&
      requested !== "settings" &&
      requested !== "mcp" &&
      requested !== "publish" &&
      requested !== "owners"
    ) {
      return;
    }
    setActiveTab(requested);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("tab");
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams]);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const response = await projectsService.getAll(
        currentPage,
        ITEMS_PER_PAGE,
        "",
        "clipper",
        "updatedAt",
      );
      setProjects(response.data);
      setTotal(response.total);
    } catch (error) {
    } finally {
      setLoading(false);
    }
  }, [currentPage]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const handleProjectDeleted = useCallback(async () => {
    if (projects.length === 1 && currentPage > 1) {
      setCurrentPage((page) => page - 1);
      return;
    }
    await loadProjects();
  }, [projects.length, currentPage, loadProjects]);

  const handleOpenProjectsDir = useCallback(async () => {
    try {
      await openClipperProjectsDir();
    } catch (error) {
      appToast.error("Error", "Could not open the project data folder.");
    }
  }, []);

  return (
    <ClipperTauriGate>
      <ClipperLayout
        headerStartExtra={
          ownersBackLink ? undefined : (
            <ClipperHomeNavToggle value={activeTab} onChange={setActiveTab} />
          )
        }
        backLink={ownersBackLink ?? undefined}
      >
        {activeTab === "integrations" ? (
          <ClipperIntegrationsView />
        ) : activeTab === "settings" ? (
          <ClipperHomeSettingsView />
        ) : activeTab === "mcp" ? (
          <ClipperHomeMcpView />
        ) : activeTab === "publish" ? (
          <ClipperPublishView onOpenProjects={() => setActiveTab("projects")} />
        ) : activeTab === "owners" ? (
          <ClipperOwnersView
            onOpenIntegrations={() => setActiveTab("integrations")}
            onHeaderBackChange={setOwnersBackLink}
          />
        ) : (
          <VStack align="stretch" gap={8} flex="1" minH={0}>
            <HStack justify="space-between" align="start" flexWrap="wrap" gap={4} flexShrink={0}>
              <VStack align="start" gap={2} flex="1" minW={0}>
                <HStack flexWrap="wrap" columnGap={6} rowGap={2}>
                  <SecondaryMainTitle
                    fontSize={{ base: "2xl", md: "3xl" }}
                    fontWeight="bold"
                    color={theme.text.primary}
                  >
                    Turn long videos into platform-ready clips
                  </SecondaryMainTitle>
                  <HStack
                    as="nav"
                    aria-label="Community links"
                    gap={0.5}
                    p={0.5}
                    flexShrink={0}
                    borderRadius="full"
                    bg={theme.surface.subtle}
                    border="1px solid"
                    borderColor={theme.border.primary}
                  >
                    {COMMUNITY_LINKS.map(({ label, href, icon }) => (
                      <Button
                        key={label}
                        asChild
                        variant="ghost"
                        size="xs"
                        borderRadius="full"
                        color={theme.text.muted}
                        _hover={{ bg: theme.surface.hover, color: theme.text.primary }}
                      >
                        <a href={href} target={isTauri() ? undefined : "_blank"} rel="noopener noreferrer">
                          {icon}
                          {label}
                        </a>
                      </Button>
                    ))}
                  </HStack>
                </HStack>
                <Text color={theme.text.muted} maxW="640px">
                  Create a Clipper project in the desktop app, upload your source video, and resume
                  trimming, captions, and exports anytime.
                </Text>
              </VStack>
              <VStack align="stretch" gap={2} minW={{ base: "full", sm: "240px" }}>
                <OutlinedActionButton
                  width="100%"
                  justifyContent="flex-start"
                  startIcon={<Plus size={16} />}
                  onClick={onCreateOpen}
                  disabled={!canCreateProject}
                >
                  New clip project
                </OutlinedActionButton>
                <OutlinedActionButton
                  width="100%"
                  justifyContent="flex-start"
                  startIcon={<FolderOpen size={16} />}
                  onClick={() => void handleOpenProjectsDir()}
                >
                  Open project data folder
                </OutlinedActionButton>
              </VStack>
            </HStack>

            {loading || (projects.length === 0 && !setup.loaded) ? (
              <Center py={16} flex="1">
                <AppLoader />
              </Center>
            ) : projects.length === 0 && !setup.setupReady ? (
              <ClipperFirstRunSetup readiness={setup} />
            ) : projects.length === 0 ? (
              <Box
                p={10}
                borderRadius="2xl"
                border="1px dashed"
                borderColor={theme.dashboard.border}
                textAlign="center"
                bg={theme.background.card}
                flex="1"
                display="flex"
                flexDirection="column"
                alignItems="center"
                justifyContent="center"
              >
                <Text color={theme.text.primary} fontWeight="semibold" mb={2}>
                  No Clipper projects yet
                </Text>
                <Text color={theme.text.muted} mb={5}>
                  Start by choosing where your source video will be stored, then upload and clip.
                </Text>
                <OutlinedActionButton
                  width="100%"
                  maxW="320px"
                  justifyContent="center"
                  startIcon={<Plus size={16} />}
                  onClick={onCreateOpen}
                >
                  Create your first clip project
                </OutlinedActionButton>
              </Box>
            ) : (
              <VStack align="stretch" gap={3}>
                {projects.map((project) => (
                  <ClipperProjectListRow
                    key={project.id}
                    project={project}
                    onUpdated={() => void loadProjects()}
                    onDeleted={() => void handleProjectDeleted()}
                  />
                ))}

                <ProjectsPagination
                  currentPage={currentPage}
                  totalItems={total}
                  itemsPerPage={ITEMS_PER_PAGE}
                  onPageChange={setCurrentPage}
                />
              </VStack>
            )}
          </VStack>
        )}

        <CreateClipperProjectModal
          isOpen={isCreateOpen}
          onClose={onCreateClose}
          onCreated={() => {
            setCurrentPage(1);
            void loadProjects();
          }}
        />
      </ClipperLayout>
    </ClipperTauriGate>
  );
}
