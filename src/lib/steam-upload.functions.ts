// Store → Steam → Upload to Steam: connect a Steam account, type Steam Guard's code, upload
// the game to a beta branch. The workflow and how its runs are read are in steam-build.ts.
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { appStoreIds } from "@/lib/app-kind";
import { githubHeaders } from "@/lib/github.functions";
import { setRepoSecrets } from "@/lib/repo-secrets.server";
import { RPGMAKER_CHECK_SCRIPT } from "@/lib/rpgmaker-check";
import {
  STEAM_SECRETS,
  STEAM_SESSION_ARTIFACT,
  STEAM_UPLOAD_BRANCH,
  STEAM_WORKFLOW_FILE,
  STEAM_WORKFLOW_PATH,
  buildSteamUploadWorkflowYaml,
  newSessionKey,
  normalizeSteamCode,
  readOnlyZipEntry,
  steamBuildFor,
  steamFailuresFromLog,
  steamUploadState,
  type SteamBuildConfig,
  type SteamRun,
  type SteamUploadState,
} from "@/lib/steam-build";

type Artifact = { id: number; expired: boolean; created_at: string; archive_download_url: string };

const GITHUB_API = "https://api.github.com";

async function assertAdmin(supabase: SupabaseClient, userId: string) {
  const { data, error } = await supabase
    .from("admins")
    .select("user_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden: not an admin");
}

async function loadSteamBuild(supabase: SupabaseClient, appId: string): Promise<SteamBuildConfig> {
  const { data, error } = await supabase.from("apps").select("*").eq("id", appId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("App not found");
  const cfg = steamBuildFor(appStoreIds(data).steam);
  if (!cfg) throw new Error("The console can't upload this game to Steam.");
  return cfg;
}

const repoUrl = (cfg: SteamBuildConfig) => `${GITHUB_API}/repos/${cfg.owner}/${cfg.repo}`;

async function gh(url: string, init: RequestInit = {}) {
  return fetch(url, {
    ...init,
    headers: { ...githubHeaders(), "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
}

async function listSecretNames(cfg: SteamBuildConfig): Promise<Set<string>> {
  const res = await gh(`${repoUrl(cfg)}/actions/secrets?per_page=100`);
  if (!res.ok) throw new Error(`GitHub didn't list the repo's secrets (${res.status}).`);
  const body = (await res.json()) as { secrets?: { name: string }[] };
  return new Set((body.secrets ?? []).map((s) => s.name));
}

async function setSecrets(cfg: SteamBuildConfig, secrets: { name: string; value: string }[]) {
  const failed = await setRepoSecrets(cfg.repo, secrets, cfg.owner);
  if (failed.length) throw new Error(`GitHub didn't save ${failed.join(", ")}. Try again.`);
}

async function deleteSecrets(cfg: SteamBuildConfig, names: string[]) {
  for (const name of names) {
    // 404: it wasn't there. Anything else is left for the next try; nothing depends on it.
    await gh(`${repoUrl(cfg)}/actions/secrets/${name}`, { method: "DELETE" }).catch(() => null);
  }
}

/** Writes the workflow when the repo's copy differs from what the console would write. */
async function ensureWorkflow(cfg: SteamBuildConfig) {
  const yaml = buildSteamUploadWorkflowYaml(cfg, RPGMAKER_CHECK_SCRIPT);
  const url = `${repoUrl(cfg)}/contents/${STEAM_WORKFLOW_PATH}`;
  const existing = await gh(url);
  let sha: string | undefined;
  if (existing.ok) {
    const body = (await existing.json()) as { sha: string; content: string };
    sha = body.sha;
    if (Buffer.from(body.content, "base64").toString("utf8") === yaml) return;
  } else if (existing.status !== 404) {
    throw new Error(`GitHub didn't answer about the Steam workflow (${existing.status}).`);
  }
  const put = await gh(url, {
    method: "PUT",
    body: JSON.stringify({
      message: "chore: Steam upload workflow (via bgp-admin)",
      content: Buffer.from(yaml).toString("base64"),
      ...(sha ? { sha } : {}),
    }),
  });
  if (!put.ok) {
    const text = await put.text();
    throw new Error(`Couldn't write the Steam workflow (${put.status}): ${text.slice(0, 200)}`);
  }
}

async function dispatch(cfg: SteamBuildConfig, inputs: Record<string, string>) {
  await ensureWorkflow(cfg);
  // A workflow file written a moment ago can take a few seconds to be dispatchable.
  for (let attempt = 0; ; attempt++) {
    const res = await gh(`${repoUrl(cfg)}/actions/workflows/${STEAM_WORKFLOW_FILE}/dispatches`, {
      method: "POST",
      body: JSON.stringify({ ref: "main", inputs }),
    });
    if (res.ok) return;
    if (res.status === 404 && attempt < 3) {
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }
    const text = await res.text();
    throw new Error(
      `GitHub didn't start the Steam workflow (${res.status}): ${text.slice(0, 200)}`,
    );
  }
}

async function listRuns(cfg: SteamBuildConfig): Promise<SteamRun[]> {
  const res = await gh(`${repoUrl(cfg)}/actions/workflows/${STEAM_WORKFLOW_FILE}/runs?per_page=10`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GitHub didn't list the Steam runs (${res.status}).`);
  const body = (await res.json()) as {
    workflow_runs?: {
      id: number;
      display_title?: string;
      name?: string;
      status: string;
      conclusion: string | null;
      created_at: string;
      html_url: string;
    }[];
  };
  return (body.workflow_runs ?? []).map((r) => ({
    id: r.id,
    title: r.display_title ?? r.name ?? "",
    status: r.status,
    conclusion: r.conclusion ?? null,
    createdAt: r.created_at,
    url: r.html_url,
  }));
}

async function runAnnotations(cfg: SteamBuildConfig, runId: number) {
  const res = await gh(`${repoUrl(cfg)}/actions/runs/${runId}/jobs`);
  if (!res.ok) return [];
  const { jobs = [] } = (await res.json()) as {
    jobs?: { id: number; conclusion?: string | null }[];
  };
  const out: { title: string; message: string; level: string }[] = [];
  for (const job of jobs.slice(0, 3)) {
    const a = await gh(`${repoUrl(cfg)}/check-runs/${job.id}/annotations`);
    const list = a.ok
      ? ((await a.json()) as { title?: string; message?: string; annotation_level?: string }[])
      : [];
    const found = list.map((x) => ({
      title: x.title ?? "",
      message: x.message ?? "",
      level: x.annotation_level ?? "",
    }));
    // A failed job with no Steam annotation may still have printed why: read its log.
    if (job.conclusion === "failure" && !found.some((x) => x.title.startsWith("steam-"))) {
      out.push(...(await jobLogFailures(cfg, job.id)));
    }
    out.push(...found);
  }
  return out;
}

/**
 * The Steam failures in a job's log. The log answers with a redirect to a signed download
 * link on another host, which needs no token: it's fetched without one.
 */
async function jobLogFailures(cfg: SteamBuildConfig, jobId: number) {
  try {
    const res = await fetch(`${repoUrl(cfg)}/actions/jobs/${jobId}/logs`, {
      headers: githubHeaders(),
      redirect: "manual",
    });
    const location = res.headers.get("location");
    const log = location ? await fetch(location) : res;
    return log.ok ? steamFailuresFromLog(await log.text()) : [];
  } catch {
    return [];
  }
}

/**
 * A run that signed in leaves the session, encrypted with the repo's key, as an artifact.
 * Copies the newest one into the STEAM_SESSION secret (the console never sees it decrypted),
 * then deletes them all and, since the session works, the password and the code.
 */
async function saveSession(cfg: SteamBuildConfig): Promise<boolean> {
  const res = await gh(
    `${repoUrl(cfg)}/actions/artifacts?name=${STEAM_SESSION_ARTIFACT}&per_page=20`,
  );
  if (!res.ok) return false;
  const { artifacts = [] } = (await res.json()) as { artifacts?: Artifact[] };
  const live = artifacts
    .filter((a) => !a.expired)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  if (!live.length) return false;
  const newest = live[0];
  const zip = await gh(newest.archive_download_url);
  if (!zip.ok) return false;
  const { data } = await readOnlyZipEntry(new Uint8Array(await zip.arrayBuffer()));
  const session = new TextDecoder().decode(data).trim();
  if (!session) return false;
  await setSecrets(cfg, [{ name: STEAM_SECRETS.session, value: session }]);
  for (const a of live) {
    await gh(`${repoUrl(cfg)}/actions/artifacts/${a.id}`, { method: "DELETE" }).catch(() => null);
  }
  await deleteSecrets(cfg, [STEAM_SECRETS.password, STEAM_SECRETS.code]);
  return true;
}

/** Old session artifacts were encrypted with a key that is about to change. */
async function dropSessionArtifacts(cfg: SteamBuildConfig) {
  const res = await gh(
    `${repoUrl(cfg)}/actions/artifacts?name=${STEAM_SESSION_ARTIFACT}&per_page=20`,
  );
  if (!res.ok) return;
  const { artifacts = [] } = (await res.json()) as { artifacts?: Artifact[] };
  for (const a of artifacts) {
    await gh(`${repoUrl(cfg)}/actions/artifacts/${a.id}`, { method: "DELETE" }).catch(() => null);
  }
}

export type SteamUpload = {
  title: string;
  steamAppId: number;
  branch: string;
  /** Where the build is made from, e.g. Bible-Games-Project/didactic-jesus-game-android. */
  repo: string;
  repoUrl: string;
  /** A Steam account name is stored (GitHub never gives a secret's value back). */
  connected: boolean;
  /** Steamworks → SteamPipe → Builds: branches, and making a build public. */
  buildsUrl: string;
  state: SteamUploadState;
};

const appInput = z.object({ appId: z.string().uuid() });

export const getSteamUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => appInput.parse(input))
  .handler(async ({ data, context }): Promise<SteamUpload> => {
    await assertAdmin(context.supabase, context.userId);
    const cfg = await loadSteamBuild(context.supabase, data.appId);
    const runs = await listRuns(cfg);
    let secrets = await listSecretNames(cfg);
    const latest = runs[0];
    // A finished run may have left a fresher session.
    if (latest?.status === "completed" && secrets.has(STEAM_SECRETS.sessionKey)) {
      if (await saveSession(cfg).catch(() => false)) secrets = await listSecretNames(cfg);
    }
    const annotations = latest?.status === "completed" ? await runAnnotations(cfg, latest.id) : [];
    const state = steamUploadState({ secrets, runs, annotations });
    return {
      title: cfg.title,
      steamAppId: cfg.appId,
      branch: STEAM_UPLOAD_BRANCH,
      repo: `${cfg.owner}/${cfg.repo}`,
      repoUrl: `https://github.com/${cfg.owner}/${cfg.repo}`,
      connected: secrets.has(STEAM_SECRETS.username),
      buildsUrl: `https://partner.steamgames.com/apps/builds/${cfg.appId}`,
      state,
    };
  });

export const connectSteamAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    appInput
      .extend({
        username: z.string().trim().min(2).max(64),
        password: z.string().min(1).max(256),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const cfg = await loadSteamBuild(context.supabase, data.appId);
    await dropSessionArtifacts(cfg);
    await deleteSecrets(cfg, [STEAM_SECRETS.session, STEAM_SECRETS.code]);
    await setSecrets(cfg, [
      { name: STEAM_SECRETS.username, value: data.username },
      { name: STEAM_SECRETS.password, value: data.password },
      { name: STEAM_SECRETS.sessionKey, value: newSessionKey() },
    ]);
    await dispatch(cfg, { mode: "login", branch: STEAM_UPLOAD_BRANCH, description: "" });
    return { ok: true };
  });

export const sendSteamGuardCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => appInput.extend({ code: z.string().max(20) }).parse(input))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const code = normalizeSteamCode(data.code);
    if (!code) throw new Error("Steam's code has five letters or numbers, like 4F7KD.");
    const cfg = await loadSteamBuild(context.supabase, data.appId);
    await setSecrets(cfg, [{ name: STEAM_SECRETS.code, value: code }]);
    await dispatch(cfg, { mode: "login", branch: STEAM_UPLOAD_BRANCH, description: "" });
    return { ok: true };
  });

/**
 * The code never arrived, or it's too old: sign in again with the stored password, so Steam
 * emails a new code. Any code typed before is dropped, so the run asks for a fresh one.
 */
export const requestNewSteamGuardCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => appInput.parse(input))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const cfg = await loadSteamBuild(context.supabase, data.appId);
    const secrets = await listSecretNames(cfg);
    if (!secrets.has(STEAM_SECRETS.password)) {
      throw new Error("Type the Steam account's name and password again.");
    }
    const runs = await listRuns(cfg);
    if (runs[0] && runs[0].status !== "completed") {
      throw new Error("A Steam run is already going. Wait for it to finish.");
    }
    await deleteSecrets(cfg, [STEAM_SECRETS.code]);
    await dispatch(cfg, { mode: "login", branch: STEAM_UPLOAD_BRANCH, description: "" });
    return { ok: true };
  });

export const uploadToSteam = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    appInput.extend({ description: z.string().trim().max(200).optional() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const cfg = await loadSteamBuild(context.supabase, data.appId);
    const secrets = await listSecretNames(cfg);
    if (!secrets.has(STEAM_SECRETS.session)) {
      throw new Error("Connect the Steam account first.");
    }
    const runs = await listRuns(cfg);
    if (runs[0] && runs[0].status !== "completed") {
      throw new Error("A Steam run is already going. Wait for it to finish.");
    }
    await dispatch(cfg, {
      mode: "upload",
      branch: STEAM_UPLOAD_BRANCH,
      description: (data.description ?? "").replace(/["\\]/g, ""),
    });
    return { ok: true };
  });

/**
 * The console app that holds a game's Steam page (steam_app_id), so a web game whose repo
 * also makes the Steam build (app-outputs.ts) can show its Upload to Steam in Deploy.
 */
export const findSteamUploadApp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ steamAppId: z.number().int().positive() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    if (!steamBuildFor(data.steamAppId)) return null;
    const { data: rows, error } = await context.supabase
      .from("apps")
      .select("id, name")
      .eq("steam_app_id", data.steamAppId)
      .limit(1);
    if (error) throw new Error(error.message);
    const row = rows?.[0] as { id: string; name: string } | undefined;
    return row ? { id: row.id, name: row.name } : null;
  });
