import {
  Box,
  Button,
  Flex,
  Heading,
  Text,
  Image,
} from "@chakra-ui/react";
import { motion } from "framer-motion";
import { Chrome } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { MainButton } from "../../../shared/components/buttons/main-button.component";
import { authService } from "../../../services/auth.service";
import { peekAuthReturnPath } from "../../../shared/auth/auth-return-path.util";
import { asset } from "../../../shared/utils/asset.util";
import { isTauri } from "../../../shared/utils/platform.util";
import { ClipperLayout } from "../../clipper/components/clipper-layout.component";
import { appToast } from "../../../shared/utils/toast.service";

const MotionBox = motion.create(Box);

const BACK_LINES_CONFIG = [
  { height: "1px", top: "5%", width: "200px", duration: 1.2, delay: 0.1, repeatDelay: 0.6, color: "rgba(30, 144, 255, 0.3)", blur: 2 },
  { height: "1px", top: "18%", width: "180px", duration: 1.3, delay: 0.8, repeatDelay: 0.7, color: "rgba(59, 130, 246, 0.3)", blur: 2 },
  { height: "1px", top: "35%", width: "220px", duration: 1.1, delay: 1.5, repeatDelay: 0.5, color: "rgba(236, 72, 153, 0.3)", blur: 2 },
  { height: "1px", top: "62%", width: "190px", duration: 1.25, delay: 0.4, repeatDelay: 0.8, color: "rgba(6, 182, 212, 0.3)", blur: 2 },
  { height: "1px", top: "85%", width: "210px", duration: 1.15, delay: 1.1, repeatDelay: 0.6, color: "rgba(0, 195, 255, 0.3)", blur: 2 },
  { height: "2px", top: "10%", width: "280px", duration: 0.9, delay: 0.3, repeatDelay: 0.4, color: "rgba(30, 144, 255, 0.5)", blur: 1 },
  { height: "2px", top: "22%", width: "320px", duration: 0.85, delay: 1.0, repeatDelay: 0.35, color: "rgba(6, 182, 212, 0.5)", blur: 1 },
  { height: "2px", top: "40%", width: "300px", duration: 0.95, delay: 0.6, repeatDelay: 0.45, color: "rgba(236, 72, 153, 0.5)", blur: 1 },
  { height: "2px", top: "55%", width: "260px", duration: 0.88, delay: 1.4, repeatDelay: 0.4, color: "rgba(59, 130, 246, 0.5)", blur: 1 },
  { height: "2px", top: "72%", width: "290px", duration: 0.92, delay: 0.2, repeatDelay: 0.5, color: "rgba(0, 195, 255, 0.5)", blur: 1 },
  { height: "4px", top: "8%", width: "400px", duration: 0.6, delay: 0.15, repeatDelay: 0.25, color: "rgba(30, 144, 255, 0.8)", blur: 0 },
  { height: "3px", top: "28%", width: "380px", duration: 0.65, delay: 0.7, repeatDelay: 0.3, color: "rgba(236, 72, 153, 0.75)", blur: 0 },
  { height: "4px", top: "45%", width: "420px", duration: 0.55, delay: 0.4, repeatDelay: 0.2, color: "rgba(6, 182, 212, 0.8)", blur: 0 },
  { height: "3px", top: "60%", width: "360px", duration: 0.68, delay: 1.2, repeatDelay: 0.28, color: "rgba(59, 130, 246, 0.75)", blur: 0 },
];

const FRONT_LINES_CONFIG = [
  { height: "4px", top: "78%", width: "440px", duration: 0.58, delay: 0.55, repeatDelay: 0.22, color: "rgba(0, 195, 255, 0.6)", blur: 0 },
  { height: "3px", top: "92%", width: "390px", duration: 0.62, delay: 1.0, repeatDelay: 0.26, color: "rgba(34, 211, 238, 0.6)", blur: 0 },
  { height: "3px", top: "15%", width: "350px", duration: 0.5, delay: 0.9, repeatDelay: 0.8, color: "rgba(255, 255, 255, 0.4)", blur: 0, glow: true },
  { height: "3px", top: "50%", width: "380px", duration: 0.48, delay: 0.25, repeatDelay: 0.9, color: "rgba(255, 255, 255, 0.4)", blur: 0, glow: true },
  { height: "3px", top: "82%", width: "340px", duration: 0.52, delay: 1.5, repeatDelay: 0.85, color: "rgba(255, 255, 255, 0.4)", blur: 0, glow: true },
  { height: "2px", top: "35%", width: "320px", duration: 0.55, delay: 0.35, repeatDelay: 0.7, color: "rgba(30, 144, 255, 0.5)", blur: 0, glow: true },
  { height: "2px", top: "65%", width: "360px", duration: 0.52, delay: 1.1, repeatDelay: 0.65, color: "rgba(6, 182, 212, 0.5)", blur: 0, glow: true },
];

const SpeedLinesBack = () => {
  const lines = useMemo(() => BACK_LINES_CONFIG.map((config, i) => (
    <MotionBox
      key={i}
      position="absolute"
      h={config.height}
      right={250}
      top={config.top}
      width={config.width}
      bg={`linear-gradient(90deg, transparent, ${config.color}, transparent)`}
      initial={{ x: 600, opacity: 0 }}
      animate={{
        x: [600, -200],
        opacity: [0, 1, 0]
      }}
      transition={{
        duration: config.duration,
        repeat: Infinity,
        delay: config.delay,
        ease: "linear",
        repeatDelay: config.repeatDelay
      }}
      style={{
        willChange: "transform, opacity",
        filter: config.blur > 0 ? `blur(${config.blur}px)` : "none",
      }}
    />
  )), []);

  return (
    <Box
      position="absolute"
      top="-50%"
      left="-50%"
      w="200%"
      h="200%"
      zIndex={0}
      pointerEvents="none"
      overflow="hidden"
      transform="rotate(15deg)"
    >
      {lines}
    </Box>
  );
};

const SpeedLinesFront = () => {
  const lines = useMemo(() => FRONT_LINES_CONFIG.map((config, i) => (
    <MotionBox
      key={i}
      position="absolute"
      h={config.height}
      right={250}
      top={config.top}
      width={config.width}
      bg={`linear-gradient(90deg, transparent, ${config.color}, transparent)`}
      initial={{ x: 600, opacity: 0 }}
      animate={{
        x: [600, -200],
        opacity: [0, 0.9, 0]
      }}
      transition={{
        duration: config.duration,
        repeat: Infinity,
        delay: config.delay,
        ease: "linear",
        repeatDelay: config.repeatDelay
      }}
      style={{
        willChange: "transform, opacity",
        filter: config.glow ? `blur(1px) drop-shadow(0 0 8px ${config.color})` : "none",
        boxShadow: config.glow ? `0 0 15px ${config.color}, 0 0 30px ${config.color}` : "none",
        mixBlendMode: "screen",
      }}
    />
  )), []);

  return (
    <Box
      position="absolute"
      top="-50%"
      left="-50%"
      w="200%"
      h="200%"
      zIndex={2}
      pointerEvents="none"
      overflow="hidden"
      transform="rotate(15deg)"
    >
      {lines}
    </Box>
  );
};

const APPLE_SIGN_IN_CACHE_KEY = "openclipper_apple_sign_in_enabled";

function supportsAppleSignIn(): boolean {
  return isTauri() && !/Win/i.test(navigator.platform || navigator.userAgent);
}

function initialAppleSignInEnabled(): boolean {
  if (!supportsAppleSignIn()) return false;
  try {
    const cached = localStorage.getItem(APPLE_SIGN_IN_CACHE_KEY);
    if (cached === "true") return true;
    if (cached === "false") return false;
  } catch {
    // ignore storage errors
  }
  return /Mac/i.test(navigator.platform || navigator.userAgent);
}

function AuthPageContent() {
  const location = useLocation();
  const [appleEnabled, setAppleEnabled] = useState(initialAppleSignInEnabled);
  const [openingApple, setOpeningApple] = useState(false);

  useEffect(() => {
    if (!supportsAppleSignIn()) return;
    const controller = new AbortController();
    void authService.appleSignInEnabled(controller.signal)
      .then((enabled) => {
        setAppleEnabled(enabled);
        try {
          localStorage.setItem(APPLE_SIGN_IN_CACHE_KEY, String(enabled));
        } catch {
          // ignore storage errors
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setAppleEnabled(false);
      });
    return () => controller.abort();
  }, []);

  const intentToken = useMemo(
    () => new URLSearchParams(location.search).get("intent"),
    [location.search],
  );

  const handleGoogleLogin = () => {
    void authService.beginGoogleLogin(intentToken || undefined).catch((error: unknown) => {
      if (/os error 1223|cancell?ed by the user/i.test(String(error))) return;
      appToast.error("Could not open sign-in", "Try again or check your default browser settings.");
    });
  };

  const handleAppleLogin = async () => {
    setOpeningApple(true);
    try {
      await authService.beginAppleLogin();
    } catch (error) {
      if (!/os error 1223|cancell?ed by the user/i.test(String(error))) {
        appToast.error("Could not start Apple sign-in", "Try again or check your connection and default browser.");
      }
    } finally {
      setOpeningApple(false);
    }
  };

  return (
    <Flex minH="100%" h="100%" bg="#050505" overflow="hidden">
      <Flex
        w="100%"
        align="center"
        justify="center"
        bg="#050505"
        position="relative"
        p={8}
      >
        <Box w="100%" maxW="480px" textAlign="center">
          <Box position="relative" mb={12} display="flex" justifyContent="center">
            <SpeedLinesBack />

            <Box rotate="15deg" position="relative" zIndex={1}>
              <Image
                src={asset("/01grepcut.webp")}
                h="220px"
                w="auto"
                objectFit="contain"
                alt="GrepCut Logo"
              />
            </Box>

            <SpeedLinesFront />
          </Box>

          <Heading
            size="2xl"
            color="white"
            mb={4}
            fontWeight="bold"
            bgGradient="linear(to-r, white, gray.400)"
            bgClip="text"
          >
            Welcome
          </Heading>
          <Text color="gray.400" fontSize="lg" mb={10}>
            Log in to continue working on your projects.
          </Text>

          <Flex direction="column" gap={3.5} maxW="380px" mx="auto" mb={12}>
            <MainButton
              onClick={handleGoogleLogin}
              width="100%"
              size="lg"
              height="60px"
              px={6}
              borderRadius="2xl"
              fontSize="19px"
              fontWeight="600"
              bg="#1c1c20"
              border="1px solid"
              borderColor="whiteAlpha.200"
              _hover={{
                bg: "#26262c",
                transform: "translateY(-2px)",
              }}
            >
              <Flex align="center" gap={3} w="228px" textAlign="left">
                <Flex w="24px" h="24px" align="center" justify="center" flexShrink={0}>
                  <Chrome size={22} />
                </Flex>
                <Text as="span">Continue with Google</Text>
              </Flex>
            </MainButton>
            {appleEnabled && (
              <Button
                type="button"
                aria-label="Continue with Apple"
                onClick={() => void handleAppleLogin()}
                disabled={openingApple}
                width="100%"
                height="60px"
                px={6}
                borderRadius="2xl"
                bg="#ffffff"
                color="#000000"
                fontFamily='-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", sans-serif'
                fontSize="19px"
                fontWeight="600"
                letterSpacing="-0.01em"
                display="inline-flex"
                alignItems="center"
                justifyContent="center"
                transition="all 0.2s"
                _focusVisible={{ outline: "2px solid white", outlineOffset: "3px" }}
                _hover={{
                  bg: "#f2f2f2",
                  transform: "translateY(-2px)",
                  _disabled: { transform: "none" },
                }}
                _active={{ transform: "translateY(0)" }}
              >
                <Flex align="center" gap={3} w="228px" textAlign="left">
                  <Flex w="24px" h="24px" align="center" justify="center" flexShrink={0}>
                    <svg
                      viewBox="-16 -16 846 1032"
                      fill="currentColor"
                      aria-hidden="true"
                      style={{ width: "18px", height: "22px", display: "block", transform: "translateY(-1px)" }}
                    >
                      <path d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z" />
                    </svg>
                  </Flex>
                  <Text as="span">Continue with Apple</Text>
                </Flex>
              </Button>
            )}
          </Flex>
        </Box>
      </Flex>
    </Flex>
  );
}

export function AuthPage() {
  const navigate = useNavigate();

  if (isTauri()) {
    return (
      <ClipperLayout
        flushContent
        backLink={{
          label: "Back",
          onClick: () => navigate(peekAuthReturnPath()),
        }}
      >
        <AuthPageContent />
      </ClipperLayout>
    );
  }

  return <AuthPageContent />;
}
