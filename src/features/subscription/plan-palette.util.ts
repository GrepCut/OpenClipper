import type { ThemeMode } from "../../theme";

export interface PlanPalette {
  cardBg: string;
  cardBgImage: string;
  ring: string;
  currentRing: string;
  title: string;
  text: string;
  muted: string;
  disabled: string;
  panelBg: string;
  divider: string;
  chipBg: string;
  chipText: string;
  ctaBg: string;
  ctaText: string;
  ctaHoverBg: string;
}

/** The recommended card, whichever plan it is. Artwork of the Pro card in GrepCut Studio; it is dark in both modes. */
const RECOMMENDED: PlanPalette = {
  cardBg: "#0f0f14",
  cardBgImage: "url(/pricing/pro-card.webp)",
  ring: "inset 0 0 0 1px rgba(179, 146, 240, 0.18)",
  currentRing: "inset 0 0 0 1px rgba(179, 146, 240, 0.6)",
  title: "#ffffff",
  text: "#e2e8f0",
  muted: "rgba(232, 224, 255, 0.75)",
  disabled: "#64748b",
  panelBg: "rgba(255, 255, 255, 0.05)",
  divider: "rgba(255, 255, 255, 0.06)",
  chipBg: "rgba(245, 181, 68, 0.12)",
  chipText: "#f5b544",
  ctaBg: "#4c3bcf",
  ctaText: "#ffffff",
  ctaHoverBg: "#7654e0",
};

const DARK: PlanPalette = {
  cardBg: "#141418",
  cardBgImage: "none",
  ring: "inset 0 0 0 1px rgba(255, 255, 255, 0.06)",
  currentRing: "inset 0 0 0 1px rgba(255, 255, 255, 0.35)",
  title: "#ffffff",
  text: "#e2e8f0",
  muted: "#94a3b8",
  disabled: "#64748b",
  panelBg: "rgba(255, 255, 255, 0.035)",
  divider: "rgba(255, 255, 255, 0.05)",
  chipBg: "rgba(245, 181, 68, 0.12)",
  chipText: "#f5b544",
  ctaBg: "rgba(255, 255, 255, 0.12)",
  ctaText: "#ffffff",
  ctaHoverBg: "rgba(255, 255, 255, 0.2)",
};

const LIGHT: PlanPalette = {
  cardBg: "#ffffff",
  cardBgImage: "none",
  ring: "inset 0 0 0 1px rgba(15, 23, 42, 0.08)",
  currentRing: "inset 0 0 0 1px rgba(15, 23, 42, 0.4)",
  title: "#0f172a",
  text: "#1e293b",
  muted: "#64748b",
  disabled: "#94a3b8",
  panelBg: "rgba(15, 23, 42, 0.035)",
  divider: "rgba(15, 23, 42, 0.06)",
  chipBg: "rgba(245, 181, 68, 0.2)",
  chipText: "#92600a",
  ctaBg: "rgba(15, 23, 42, 0.08)",
  ctaText: "#0f172a",
  ctaHoverBg: "rgba(15, 23, 42, 0.14)",
};

export function planPalette(isRecommended: boolean, mode: ThemeMode): PlanPalette {
  if (isRecommended) return RECOMMENDED;
  return mode === "dark" ? DARK : LIGHT;
}
