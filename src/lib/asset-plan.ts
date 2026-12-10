/**
 * What an icon or splash upload on the Branding tab does.
 *
 * - A phone app (its repo has a Capacitor config): the image goes to mobile-assets/ and
 *   the generate-assets workflow makes every iOS and Android size from it.
 * - Any other repo (a website, a game not set up as a phone app yet): there are no phone
 *   sizes to make, and the workflow would fail at "Check if assets exist". The icon only
 *   changes the picture the console shows for the game; a splash screen doesn't exist.
 */
export type AssetPlan = "generate" | "console-icon-only" | "no-splash";

export function assetPlan(type: "icon" | "splash", isPhoneApp: boolean): AssetPlan {
  if (isPhoneApp) return "generate";
  return type === "icon" ? "console-icon-only" : "no-splash";
}

export const NO_SPLASH_MESSAGE =
  "This game isn't set up as a phone app, so it has no splash screen. Set it up as an app first (Setup tab).";

export const CONSOLE_ICON_ONLY_MESSAGE =
  "Icon changed in the console. This game isn't set up as a phone app, so there are no phone icon sizes to make.";

/** The game repo's Capacitor config files: either one makes it a phone app. */
export const CAPACITOR_CONFIG_FILES = ["capacitor.config.ts", "capacitor.config.json"] as const;
