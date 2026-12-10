import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireWebGame } from "@/lib/app-kind";
import {
  ANDROID_MANIFEST_PATH,
  currentOrientation,
  INFO_PLIST_PATH,
  ORIENTATION_LABELS,
  setManifestOrientation,
  setPlistOrientation,
  type ScreenOrientation,
} from "@/lib/screen-orientation";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Supabase client, as in the other server functions
async function loadGame(supabase: any, userId: string, appId: string) {
  const { data: admin, error: adminError } = await supabase
    .from("admins")
    .select("user_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (adminError) throw new Error(adminError.message);
  if (!admin) throw new Error("Forbidden: not an admin");

  const { data, error } = await supabase
    .from("apps")
    .select("github_owner, github_repo, default_ref")
    .eq("id", appId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("App not found");
  const app = requireWebGame(data);
  return { owner: app.github_owner, repo: app.github_repo, branch: app.default_ref || "main" };
}

function githubHeaders() {
  const token = process.env.GITHUB_PAT;
  if (!token) throw new Error("GITHUB_PAT not configured");
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "bgp-admin-orientation",
  };
}

type RepoFile = { text: string; sha: string };
type Game = { owner: string; repo: string; branch: string };

async function readFile(game: Game, path: string): Promise<RepoFile | null> {
  const res = await fetch(
    `https://api.github.com/repos/${game.owner}/${game.repo}/contents/${path}?ref=${encodeURIComponent(game.branch)}`,
    { headers: githubHeaders() },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Could not read ${path}: GitHub said ${res.status}`);
  const json = (await res.json()) as { content?: string; sha: string };
  const bin = atob((json.content ?? "").replace(/\s/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return { text: new TextDecoder().decode(bytes), sha: json.sha };
}

async function writeFile(game: Game, path: string, file: RepoFile, text: string, message: string) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const res = await fetch(
    `https://api.github.com/repos/${game.owner}/${game.repo}/contents/${path}`,
    {
      method: "PUT",
      headers: githubHeaders(),
      body: JSON.stringify({ message, content: btoa(bin), branch: game.branch, sha: file.sha }),
    },
  );
  if (!res.ok) {
    throw new Error(
      `Could not save ${path}: GitHub said ${res.status} ${(await res.text()).slice(0, 200)}`,
    );
  }
}

/** Which way the game's phone app can be held, read from its native files. */
export const getScreenOrientation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const game = await loadGame(context.supabase, context.userId, data.appId);
    const [plist, manifest] = await Promise.all([
      readFile(game, INFO_PLIST_PATH),
      readFile(game, ANDROID_MANIFEST_PATH),
    ]);
    return {
      orientation: currentOrientation(plist?.text ?? null, manifest?.text ?? null),
      ios: plist !== null,
      android: manifest !== null,
    };
  });

/**
 * Locks the game's phone app to landscape or portrait, or lets it turn. Commits the
 * change to the native files on the game's default branch; players get it with the next
 * app update from the Deploy tab. The web version is not affected.
 */
export const setScreenOrientation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) =>
    z
      .object({ appId: z.string().uuid(), orientation: z.enum(["landscape", "portrait", "any"]) })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const game = await loadGame(context.supabase, context.userId, data.appId);
    const orientation: ScreenOrientation = data.orientation;
    const [plist, manifest] = await Promise.all([
      readFile(game, INFO_PLIST_PATH),
      readFile(game, ANDROID_MANIFEST_PATH),
    ]);
    if (!plist && !manifest) {
      throw new Error(
        "This game isn't set up as a phone app yet (no iOS or Android project), so there is nothing to lock. Set it up in the Setup tab first.",
      );
    }

    // Work out both files before saving either, so a file that can't be changed safely
    // stops the whole change instead of leaving iOS and Android different.
    const nextPlist = plist ? setPlistOrientation(plist.text, orientation) : null;
    const nextManifest = manifest ? setManifestOrientation(manifest.text, orientation) : null;
    const label = ORIENTATION_LABELS[orientation].toLowerCase();
    let changed = 0;
    if (plist && nextPlist !== null && nextPlist !== plist.text) {
      await writeFile(
        game,
        INFO_PLIST_PATH,
        plist,
        nextPlist,
        `iOS: screen orientation ${label} (bgp-admin)`,
      );
      changed++;
    }
    if (manifest && nextManifest !== null && nextManifest !== manifest.text) {
      await writeFile(
        game,
        ANDROID_MANIFEST_PATH,
        manifest,
        nextManifest,
        `Android: screen orientation ${label} (bgp-admin)`,
      );
      changed++;
    }
    return { orientation, changed };
  });
