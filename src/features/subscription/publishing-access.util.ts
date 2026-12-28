import type {
  SocialOAuthFlow,
  SocialPublishablePlatform,
  SocialPublishingAccess,
  XPublishingAccess,
} from "../../services/types/social-auth.types";

/**
 * Platforms parked until their Meta app review is done. Their cards stay greyed out and their
 * formats are export-only; removing an entry fully restores the integration.
 */
const COMING_SOON_PLATFORMS: ReadonlySet<SocialPublishablePlatform> = new Set([
  "facebook",
  "instagram",
  "threads",
]);

export function isComingSoonPlatform(platform: SocialPublishablePlatform): boolean {
  return COMING_SOON_PLATFORMS.has(platform);
}

/** Publish platform behind an OAuth flow; Meta sign-in connects a Facebook Page. */
export function platformForOAuthFlow(flow: SocialOAuthFlow): SocialPublishablePlatform {
  return flow === "meta" ? "facebook" : flow;
}

export interface PublishingAccess {
  socialPublishing: SocialPublishingAccess | null;
  xPublishing: XPublishingAccess | null;
}

/** Whether the plan includes the platform. Unknown until the first status, when the server decides instead. */
export function canPublishTo(
  access: PublishingAccess,
  platform: SocialPublishablePlatform,
): boolean {
  return (platform === "x" ? access.xPublishing : access.socialPublishing)?.allowed !== false;
}
