/**
 * Games whose one repo ships more than the usual iOS + Android pair.
 *
 * A web game normally ships one app to each store under one bundle ID. Didactic Jesus
 * Game is built from a single repo into four releases: the full Android app, a free
 * Android demo (another Google Play app, built with BGP_DEMO=1 so the game stops after
 * the Annunciation at the well), the iOS app (whose App Store bundle ID differs from the
 * Android package), and the Steam build (steam-build.ts). Like STEAM_BUILDS, the list
 * lives here rather than in the database: it changes rarely and needs no migration.
 */

type RepoFields = { github_owner?: string | null; github_repo?: string | null };
type BundleFields = RepoFields & { bundle_id?: string | null };

export type AndroidDemoOutput = {
  /** Google Play package of the demo app. */
  packageName: string;
  /** Name under the icon on the phone, so the demo and the full game can be told apart. */
  appLabel: string;
  /** Environment for the game's own `bun run build` (the repo's scripts/build.mjs reads it). */
  buildEnv: Record<string, string>;
};

export type AppOutputs = {
  /** App Store bundle ID, when it isn't the Android package. */
  iosBundleId?: string;
  androidDemo?: AndroidDemoOutput;
  /** Steam App ID of the desktop build made from this repo (see steam-build.ts). */
  steamAppId?: number;
};

/** The demo's signing secrets: its own upload key, since it is another Google Play app. */
export const DEMO_KEYSTORE_SECRETS = [
  "DEMO_ANDROID_KEYSTORE",
  "DEMO_KEYSTORE_PASSWORD",
  "DEMO_KEY_ALIAS",
] as const;

const OUTPUTS: Record<string, AppOutputs> = {
  "bible-games-project/didactic-jesus-game-android": {
    iosBundleId: "com.biblegamesproject.didacticjesusgame.pro",
    androidDemo: {
      packageName: "com.biblegamesproject.didacticjesusgame",
      appLabel: "Didactic Jesus Demo",
      buildEnv: { BGP_DEMO: "1" },
    },
    steamAppId: 2138140,
  },
};

export function appOutputs(app: RepoFields): AppOutputs {
  if (!app.github_owner || !app.github_repo) return {};
  return OUTPUTS[`${app.github_owner}/${app.github_repo}`.toLowerCase()] ?? {};
}

/** The bundle ID App Store Connect knows the game's iOS app by. */
export function iosBundleIdOf(app: BundleFields): string | null {
  return appOutputs(app).iosBundleId ?? (app.bundle_id?.trim() || null);
}
