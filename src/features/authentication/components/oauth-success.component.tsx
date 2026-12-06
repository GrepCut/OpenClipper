import { useEffect, useMemo, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../../shared/hooks/use-auth.hook";
import { appToast } from "../../../shared/utils/toast.service";
import { isTauri } from "../../../shared/utils/platform.util";
import { OAuthProcessingLayout } from "./oauth-processing-layout.component";
import { exchangeDesktopTicketIfNeeded } from "./oauth-callback-utils.util";
import { trackEvent } from "../../../lib/analytics.util";
import { consumeAuthReturnPath } from "../../../shared/auth/auth-return-path.util";
import { authService } from "../../../services/auth.service";

const LOGIN_ERRORS = new Map([
  ["apple_email_in_use", "This email is already in use. Sign in with the method you used to create your account."],
  ["apple_account_banned", "This account has been suspended."],
  ["apple_login_failed", "Apple sign-in could not be completed. Try again from OpenClipper."],
  ["apple_account_exists", "This email belongs to an account that uses Sign in with Apple. Continue with Apple instead."],
]);

export function OAuthSuccess() {
  const navigate = useNavigate();
  const location = useLocation();
  const { checkAuthStatus, completeDesktopLogin } = useAuth();
  const hasRun = useRef(false);

  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const ticket = params.get("ticket");
  const intentToken = params.get("intent");
  const error = params.get("error");
  const isApple = params.get("provider") === "apple";

  useEffect(() => {
    if (hasRun.current) return;
    hasRun.current = true;

    void finalizeOAuth();
  }, [params]);

  const finalizeOAuth = async () => {
    if (error) {
      if (error === "apple_login_cancelled") {
        appToast.info("Apple sign-in cancelled");
        navigate("/auth", { replace: true });
        return;
      }
      return handleLoginError(LOGIN_ERRORS.get(error));
    }
    try {
      if (isTauri() && ticket) {
        const verifier = isApple ? authService.getAppleVerifier() : undefined;
        if (isApple && !verifier) throw new Error("Apple sign-in attempt expired.");
        await exchangeDesktopTicketIfNeeded(ticket, { completeDesktopLogin, verifier });
        if (verifier) authService.clearAppleVerifier(verifier);
      } else {
        if (isApple) throw new Error("Missing Apple desktop sign-in ticket.");
        await checkAuthStatus();
      }

      trackEvent("login");

      appToast.success(
        "Logged in successfully",
        "Welcome to the application! You can now manage your projects."
      );

      if (intentToken) {
        appToast.error(
          "Subscription error",
          "Subscription checkout is not available in Clipper.",
          { duration: 5000 }
        );
      }

      navigate(consumeAuthReturnPath(), { replace: true });
    } catch (error) {
      handleLoginError();
    }
  };

  const handleLoginError = (message = "Failed to finalize login. Try again.") => {
    appToast.error(
      "Login error",
      message,
      { duration: 5000 }
    );
    navigate("/auth", { replace: true });
  };

  return (
    <OAuthProcessingLayout />
  );
}
