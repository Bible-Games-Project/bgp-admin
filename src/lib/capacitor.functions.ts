import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  PREVIEW_WORKFLOW_PATH,
  previewWorkflowYamlFor,
  commitPreviewWorkflow,
  findRepoProblem,
} from "@/lib/github.functions";
import { assertNotSelfRepo, isSelfRepo } from "@/lib/self-repo";
import { buildRepoOf, NOT_A_WEB_GAME_MESSAGE, requireWebGame } from "@/lib/app-kind";
import {
  appOutputs,
  DEMO_KEYSTORE_SECRETS,
  iosBundleIdOf,
  type AndroidDemoOutput,
} from "@/lib/app-outputs";

async function assertAdmin(supabase: any, userId: string) {
  const { data, error } = await supabase
    .from("admins")
    .select("user_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden: not an admin");
}

async function loadApp(supabase: any, appId: string) {
  const { data, error } = await supabase.from("apps").select("*").eq("id", appId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("App not found");
  // Everything in this file acts on a web game's GitHub repo.
  return requireWebGame(data);
}

function githubHeaders() {
  const token = process.env.GITHUB_PAT;
  if (!token) throw new Error("GITHUB_PAT not configured");
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "bgp-admin-capacitor",
  };
}

export const checkCapacitorStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    const branch = app.default_ref || "main";

    // A missing repo would otherwise read as "Capacitor not installed yet".
    const repoProblem = await findRepoProblem({
      owner: app.github_owner,
      repo: app.github_repo,
      branch,
      fieldsOnGeneralTab: true,
    });
    if (repoProblem) throw new Error(repoProblem);

    const base = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/contents`;

    const checkPath = async (path: string) => {
      const res = await fetch(`${base}/${path}?ref=${encodeURIComponent(branch)}`, {
        headers: githubHeaders(),
      });
      return res.ok;
    };

    const [hasTsConfig, hasJsonConfig, hasIos, hasAndroid] = await Promise.all([
      checkPath("capacitor.config.ts"),
      checkPath("capacitor.config.json"),
      checkPath("ios"),
      checkPath("android"),
    ]);

    return {
      hasConfig: hasTsConfig || hasJsonConfig,
      hasIos,
      hasAndroid,
    };
  });

export const checkAndroidKeystoreSecrets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    const base = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/actions/secrets`;
    const [r1, r2, r3] = await Promise.all([
      fetch(`${base}/ANDROID_KEYSTORE`, { headers: githubHeaders() }),
      fetch(`${base}/KEYSTORE_PASSWORD`, { headers: githubHeaders() }),
      fetch(`${base}/KEY_ALIAS`, { headers: githubHeaders() }),
    ]);
    return { configured: r1.ok && r2.ok && r3.ok };
  });

/**
 * The Android demo's upload key (app-outputs.ts). Null for a game with no demo app;
 * otherwise whether the repo has all three DEMO_ secrets.
 */
export const checkAndroidDemoKeystoreSecrets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    const demo = appOutputs(app).androidDemo;
    if (!demo) return { demo: null, configured: false };
    const base = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/actions/secrets`;
    const found = await Promise.all(
      DEMO_KEYSTORE_SECRETS.map((name) => fetch(`${base}/${name}`, { headers: githubHeaders() })),
    );
    return {
      demo: { packageName: demo.packageName },
      configured: found.every((r) => r.ok),
    };
  });

export const generateAndroidKeystoreSecrets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);

    const password = randomBytes(16).toString("hex");
    const alias = "release";
    const dispatchedAt = new Date().toISOString();

    const workflowUrl = `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/workflows/generate-android-keystore.yml/dispatches`;
    const workflowRes = await fetch(workflowUrl, {
      method: "POST",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        ref: "main",
        inputs: {
          github_owner: app.github_owner,
          github_repo: app.github_repo,
          app_name: app.name,
          pat: process.env.GITHUB_PAT ?? "",
          password,
          alias,
        },
      }),
    });

    if (!workflowRes.ok) {
      const text = await workflowRes.text();
      throw new Error(`Failed to trigger keystore workflow: ${workflowRes.status} ${text}`);
    }

    await new Promise((r) => setTimeout(r, 4000));

    const runsUrl = `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/workflows/generate-android-keystore.yml/runs?per_page=5&created=>=${dispatchedAt.substring(0, 19)}Z`;
    let runId: number | null = null;

    for (let attempt = 0; attempt < 6; attempt++) {
      const runsRes = await fetch(runsUrl, { headers: githubHeaders() });
      if (runsRes.ok) {
        const runsData = (await runsRes.json()) as any;
        const match = (runsData.workflow_runs ?? []).find(
          (r: any) => new Date(r.created_at) >= new Date(dispatchedAt),
        );
        if (match) {
          runId = match.id;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 3000));
    }

    if (!runId) {
      throw new Error("Keystore workflow triggered but run not found. Check GitHub Actions.");
    }

    const pollTimeoutMs = 5 * 60 * 1000;
    const pollStart = Date.now();
    let conclusion: string | null = null;

    while (Date.now() - pollStart < pollTimeoutMs) {
      await new Promise((r) => setTimeout(r, 8000));
      const runRes = await fetch(
        `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
        { headers: githubHeaders() },
      );
      if (!runRes.ok) continue;
      const runData = (await runRes.json()) as any;
      if (runData.status === "completed") {
        conclusion = runData.conclusion;
        break;
      }
    }

    if (!conclusion) {
      throw new Error(
        `Keystore workflow timed out. Check: https://github.com/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
      );
    }
    if (conclusion !== "success") {
      throw new Error(
        `Keystore workflow failed (${conclusion}). See: https://github.com/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
      );
    }

    return {
      success: true,
      password,
      alias,
      runUrl: `https://github.com/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
      message: `Android keystore generated. ANDROID_KEYSTORE, KEYSTORE_PASSWORD and KEY_ALIAS have been set in ${app.github_owner}/${app.github_repo}.`,
    };
  });

function parseMobileProvision(base64: string): { profileName: string; teamId: string } {
  const buf = Buffer.from(base64, "base64");
  const str = buf.toString("binary");
  const start = str.indexOf("<?xml");
  const end = str.indexOf("</plist>") + "</plist>".length;
  if (start === -1 || end < 8) throw new Error("Invalid .mobileprovision file");
  const plist = str.substring(start, end);

  const nameMatch = plist.match(/<key>Name<\/key>\s*<string>([^<]+)<\/string>/);
  if (!nameMatch) throw new Error("Could not extract profile name from provisioning profile");

  const teamMatch = plist.match(/<key>TeamIdentifier<\/key>\s*<array>\s*<string>([^<]+)<\/string>/);
  if (!teamMatch) throw new Error("Could not extract team ID from provisioning profile");

  return { profileName: nameMatch[1], teamId: teamMatch[1] };
}

export const checkIosSecrets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    const base = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/actions/secrets`;
    const [r1, r2] = await Promise.all([
      fetch(`${base}/IOS_BUILD_PROVISION_PROFILE_BASE64`, { headers: githubHeaders() }),
      fetch(`${base}/IOS_EXPORT_OPTIONS_PLIST`, { headers: githubHeaders() }),
    ]);
    return { configured: r1.ok && r2.ok };
  });

export const configureIosSecrets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) =>
    z.object({ appId: z.string().uuid(), mobileProvisionBase64: z.string().min(1) }).parse(i),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);

    if (!app.bundle_id) {
      throw new Error("Bundle ID is required. Set it in the General tab first.");
    }

    const { profileName, teamId } = parseMobileProvision(data.mobileProvisionBase64);

    const exportOptionsPlist = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "    <key>method</key>",
      "    <string>app-store</string>",
      "    <key>teamID</key>",
      `    <string>${teamId}</string>`,
      "    <key>provisioningProfiles</key>",
      "    <dict>",
      `        <key>${app.bundle_id}</key>`,
      `        <string>${profileName}</string>`,
      "    </dict>",
      "</dict>",
      "</plist>",
    ].join("\n");

    const exportOptionsBase64 = Buffer.from(exportOptionsPlist).toString("base64");
    const dispatchedAt = new Date().toISOString();

    const workflowUrl = `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/workflows/set-ios-secrets.yml/dispatches`;
    const workflowRes = await fetch(workflowUrl, {
      method: "POST",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        ref: "main",
        inputs: {
          github_owner: app.github_owner,
          github_repo: app.github_repo,
          pat: process.env.GITHUB_PAT ?? "",
          provision_base64: data.mobileProvisionBase64,
          export_options_base64: exportOptionsBase64,
        },
      }),
    });

    if (!workflowRes.ok) {
      const text = await workflowRes.text();
      throw new Error(`Failed to trigger iOS secrets workflow: ${workflowRes.status} ${text}`);
    }

    await new Promise((r) => setTimeout(r, 4000));

    const runsUrl = `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/workflows/set-ios-secrets.yml/runs?per_page=5&created=>=${dispatchedAt.substring(0, 19)}Z`;
    let runId: number | null = null;

    for (let attempt = 0; attempt < 6; attempt++) {
      const runsRes = await fetch(runsUrl, { headers: githubHeaders() });
      if (runsRes.ok) {
        const runsData = (await runsRes.json()) as any;
        const match = (runsData.workflow_runs ?? []).find(
          (r: any) => new Date(r.created_at) >= new Date(dispatchedAt),
        );
        if (match) {
          runId = match.id;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 3000));
    }

    if (!runId)
      throw new Error("iOS secrets workflow triggered but run not found. Check GitHub Actions.");

    const pollTimeoutMs = 3 * 60 * 1000;
    const pollStart = Date.now();
    let conclusion: string | null = null;

    while (Date.now() - pollStart < pollTimeoutMs) {
      await new Promise((r) => setTimeout(r, 6000));
      const runRes = await fetch(
        `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
        { headers: githubHeaders() },
      );
      if (!runRes.ok) continue;
      const runData = (await runRes.json()) as any;
      if (runData.status === "completed") {
        conclusion = runData.conclusion;
        break;
      }
    }

    if (!conclusion)
      throw new Error(
        `iOS secrets workflow timed out. Check: https://github.com/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
      );
    if (conclusion !== "success")
      throw new Error(
        `iOS secrets workflow failed (${conclusion}). See: https://github.com/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
      );

    return {
      success: true,
      profileName,
      teamId,
      message: `IOS_BUILD_PROVISION_PROFILE_BASE64 and IOS_EXPORT_OPTIONS_PLIST set in ${app.github_owner}/${app.github_repo}.`,
    };
  });

export const checkAndroidSigning = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    const branch = app.default_ref || "main";
    const url = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/contents/android/app/build.gradle?ref=${encodeURIComponent(branch)}`;
    const res = await fetch(url, { headers: githubHeaders() });
    if (!res.ok) return { configured: false, fileExists: false };
    const json = (await res.json()) as any;
    const content = Buffer.from(json.content, "base64").toString("utf-8");
    return { configured: content.includes("signingConfigs"), fileExists: true };
  });

export const configureAndroidSigning = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    const branch = app.default_ref || "main";
    const apiUrl = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/contents/android/app/build.gradle`;
    const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
      headers: githubHeaders(),
    });
    if (!getRes.ok) {
      throw new Error("android/app/build.gradle not found. Run Capacitor setup first (Step 1).");
    }
    const existing = (await getRes.json()) as any;
    const original = Buffer.from(existing.content, "base64").toString("utf-8");

    if (original.includes("signingConfigs")) {
      return {
        success: true,
        message: "Android signing was already configured.",
        commitUrl: undefined as string | undefined,
      };
    }

    const KEYSTORE_BLOCK = [
      'def keystorePropertiesFile = rootProject.file("key.properties")',
      "def keystoreProperties = new Properties()",
      "if (keystorePropertiesFile.exists()) {",
      "    keystoreProperties.load(new FileInputStream(keystorePropertiesFile))",
      "}",
      "",
    ].join("\n");

    const SIGNING_CONFIGS = [
      "    signingConfigs {",
      "        release {",
      "            if (keystorePropertiesFile.exists()) {",
      "                keyAlias keystoreProperties['keyAlias']",
      "                keyPassword keystoreProperties['keyPassword']",
      "                storeFile file(keystoreProperties['storeFile'])",
      "                storePassword keystoreProperties['storePassword']",
      "            }",
      "        }",
      "    }",
    ].join("\n");

    // Insert keystore block before `android {`
    let modified = original.replace(/(android\s*\{)/, `${KEYSTORE_BLOCK}\n$1`);

    // Insert signingConfigs block before `buildTypes {`
    modified = modified.replace(/(\s+buildTypes\s*\{)/, `\n${SIGNING_CONFIGS}\n$1`);

    // Add signingConfig inside the release block (first occurrence)
    modified = modified.replace(
      /(buildTypes[\s\S]*?release\s*\{)/,
      "$1\n            signingConfig signingConfigs.release",
    );

    const base64Content = Buffer.from(modified).toString("base64");
    const putRes = await fetch(apiUrl, {
      method: "PUT",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "chore: configure Android signing via bgp-admin",
        content: base64Content,
        branch,
        sha: existing.sha,
      }),
    });

    if (!putRes.ok) {
      const text = await putRes.text();
      throw new Error(`Failed to update build.gradle: ${putRes.status} ${text.slice(0, 200)}`);
    }

    const result = (await putRes.json()) as any;
    return {
      success: true,
      message: "Android signing configured in android/app/build.gradle.",
      commitUrl: result.commit?.html_url as string | undefined,
    };
  });

export const checkDeployWorkflow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    const branch = app.default_ref || "main";
    const url = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/contents/.github/workflows/deploy.yml?ref=${encodeURIComponent(branch)}`;
    const res = await fetch(url, { headers: githubHeaders() });
    if (!res.ok) return { exists: false, outdated: false, missingFeatures: [] as string[] };

    // Workflows committed by older versions of bgp-admin lack inputs that the reusable
    // workflows now expect, so flag them for regeneration instead of failing at deploy time.
    const content = await readBase64File(res);

    const missingFeatures: string[] = [];
    if (!content.includes("bundle-identifier:")) {
      missingFeatures.push("iOS App Store review submission (bundle-identifier)");
    }
    if (!content.includes("release-notes:")) {
      missingFeatures.push("Play Store release notes (release-notes)");
    }
    if (!content.includes("ios-result:")) {
      missingFeatures.push("Telegram message when a deploy fails (ios-result, android-result)");
    }
    if (!content.includes("HAS_ANDROID:")) {
      missingFeatures.push(
        "Automatic deploys (push to deploy-app, merged pull request) only to the stores the game is set up for",
      );
    }
    const iosBundleId = iosBundleIdOf(app);
    if (iosBundleId && !content.includes(`bundle-identifier: ${JSON.stringify(iosBundleId)}`)) {
      missingFeatures.push(`The current bundle ID, ${iosBundleId}`);
    }
    const demo = appOutputs(app).androidDemo;
    if (demo && !content.includes("deploy_android_demo:")) {
      missingFeatures.push(`The Android demo app, ${demo.packageName}`);
    }

    // Anything else that differs from what this version of bgp-admin would commit
    // (an older app name, an older notify job...) still counts as out of date.
    const expected = app.bundle_id ? deployWorkflowFor(app) : content;
    return {
      exists: true,
      outdated: missingFeatures.length > 0 || content !== expected,
      missingFeatures,
    };
  });

async function readBase64File(res: Response) {
  const file = (await res.json()) as { content?: string; encoding?: string };
  return file.content && file.encoding === "base64"
    ? Buffer.from(file.content, "base64").toString("utf-8")
    : "";
}

export const createDeployWorkflow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    assertNotSelfRepo(app, "deploy-workflow");

    if (!app.bundle_id) {
      throw new Error("Bundle ID is required. Set it in the General tab first.");
    }

    const branch = app.default_ref || "main";
    const content = deployWorkflowFor(app);

    const filePath = ".github/workflows/deploy.yml";
    const apiUrl = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/contents/${filePath}`;

    // Fetch existing SHA if the file already exists (needed for updates)
    const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
      headers: githubHeaders(),
    });
    let sha: string | undefined;
    if (getRes.ok) {
      const existing = (await getRes.json()) as any;
      sha = existing.sha;
    }

    const base64Content = Buffer.from(content).toString("base64");
    const putRes = await fetch(apiUrl, {
      method: "PUT",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "chore: add deploy workflow via bgp-admin",
        content: base64Content,
        branch,
        ...(sha && { sha }),
      }),
    });

    if (!putRes.ok) {
      const text = await putRes.text();
      throw new Error(`Failed to create deploy workflow: ${putRes.status} ${text.slice(0, 200)}`);
    }

    const result = (await putRes.json()) as any;
    return {
      success: true,
      commitUrl: result.commit?.html_url as string | undefined,
      message: "deploy.yml created successfully.",
    };
  });

/** The deploy.yml for this app as this version of bgp-admin writes it. */
export function deployWorkflowFor(app: {
  bundle_id: string;
  name: string;
  github_owner?: string | null;
  github_repo?: string | null;
}) {
  const outputs = appOutputs(app);
  return buildDeployWorkflowYaml({
    bundleId: app.bundle_id,
    appName: app.name,
    iosBundleId: outputs.iosBundleId,
    androidDemo: outputs.androidDemo,
  });
}

/**
 * The deploy.yml bgp-admin commits into an app repo. The check above compares against it.
 * A game with extra releases (app-outputs.ts) gets its iOS bundle ID and an android-demo
 * job; for every other game the file is exactly what it was before those existed, so no
 * repo reads as out of date because of them.
 */
export function buildDeployWorkflowYaml({
  bundleId,
  appName,
  iosBundleId,
  androidDemo,
}: {
  bundleId: string;
  appName: string;
  iosBundleId?: string;
  androidDemo?: AndroidDemoOutput;
}): string {
  const demo = androidDemo;
  const demoInput = demo
    ? [
        "      deploy_android_demo:",
        `        description: ${JSON.stringify(`Deploy the Android demo (${demo.packageName})`)}`,
        "        type: boolean",
        "        default: false",
      ]
    : [];
  const demoPlanEnv = demo
    ? [
        "          ASKED_DEMO: ${{ inputs.deploy_android_demo == true }}",
        "          HAS_DEMO: ${{ secrets.DEMO_ANDROID_KEYSTORE != '' && secrets.DEMO_KEYSTORE_PASSWORD != '' && secrets.DEMO_KEY_ALIAS != '' }}",
      ]
    : [];
  // The demo is its own release: a push or a merged pull request never ships it, only
  // the console's box does.
  const demoPlanRun = demo
    ? [
        '          demo=false; [ "$EVENT" = "workflow_dispatch" ] && demo=$ASKED_DEMO',
        '          echo "android_demo=$demo" >> "$GITHUB_OUTPUT"',
      ]
    : [];
  const demoJob = demo
    ? [
        "  android-demo:",
        "    needs: plan",
        "    if: needs.plan.outputs.android_demo == 'true'",
        "    uses: Bible-Games-Project/bgp-admin/.github/workflows/deploy-android.yml@main",
        "    with:",
        `      package-name: ${demo.packageName}`,
        `      application-id: ${demo.packageName}`,
        `      app-label: ${JSON.stringify(demo.appLabel)}`,
        `      build-env: ${JSON.stringify(
          Object.entries(demo.buildEnv)
            .map(([k, v]) => `${k}=${v}`)
            .join("\n"),
        )}`,
        "      marketing-version: ${{ inputs.marketing_version }}",
        "      skip-upload: ${{ inputs.generate_aab_only == true }}",
        "      play-track: ${{ inputs.production == true && 'production' || 'internal' }}",
        "      release-notes: ${{ inputs.release_notes }}",
        "    secrets:",
        "      ANDROID_KEYSTORE: ${{ secrets.DEMO_ANDROID_KEYSTORE }}",
        "      KEYSTORE_PASSWORD: ${{ secrets.DEMO_KEYSTORE_PASSWORD }}",
        "      KEY_ALIAS: ${{ secrets.DEMO_KEY_ALIAS }}",
        "      GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: ${{ secrets.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON }}",
        "",
      ]
    : [];
  const builds = demo ? "[ios, android, android-demo]" : "[ios, android]";
  const notifyIf = demo
    ? "      always() && (needs.ios.result != 'skipped' || needs.android.result != 'skipped' || needs.android-demo.result != 'skipped')"
    : "      always() && (needs.ios.result != 'skipped' || needs.android.result != 'skipped')";
  const tagIf = demo
    ? "    if: always() && (needs.ios.result == 'success' || needs.android.result == 'success' || needs.android-demo.result == 'success')"
    : "    if: always() && (needs.ios.result == 'success' || needs.android.result == 'success')";

  return [
    "name: Deploy",
    "",
    "on:",
    "  push:",
    "    branches: [deploy-app]",
    "  pull_request:",
    "    branches: [main]",
    "    types: [closed]",
    "  workflow_dispatch:",
    "    inputs:",
    "      deploy_ios:",
    '        description: "Deploy iOS"',
    "        type: boolean",
    "        default: false",
    "      deploy_android:",
    '        description: "Deploy Android"',
    "        type: boolean",
    "        default: false",
    ...demoInput,
    "      marketing_version:",
    '        description: "Marketing version (e.g. 1.0). Leave empty to use package.json"',
    "        type: string",
    '        default: ""',
    "      generate_aab_only:",
    '        description: "Build AAB without uploading to Google Play (saves as downloadable artifact)"',
    "        type: boolean",
    "        default: false",
    "      production:",
    '        description: "Publish to production (Play Store production track + submit iOS build for App Store review)"',
    "        type: boolean",
    "        default: false",
    "      release_notes:",
    '        description: "Release notes / What\'s New (required for iOS production submission)"',
    "        type: string",
    '        default: ""',
    "",
    "jobs:",
    "  # Which stores this run publishes to. Started from the console (workflow_dispatch):",
    "  # the platforms ticked there. Started by a push to deploy-app or a merged pull",
    "  # request: only the platforms whose signing secrets this repo has, the same rule the",
    "  # console's Deploy tab uses, so a game that isn't on one store never fails there.",
    "  plan:",
    "    runs-on: ubuntu-latest",
    "    outputs:",
    "      ios: ${{ steps.plan.outputs.ios }}",
    "      android: ${{ steps.plan.outputs.android }}",
    ...(demo ? ["      android_demo: ${{ steps.plan.outputs.android_demo }}"] : []),
    "    steps:",
    "      - id: plan",
    "        env:",
    "          EVENT: ${{ github.event_name }}",
    "          MERGED: ${{ github.event.pull_request.merged == true }}",
    "          ASKED_IOS: ${{ inputs.deploy_ios == true }}",
    "          ASKED_ANDROID: ${{ inputs.deploy_android == true || inputs.generate_aab_only == true }}",
    "          HAS_IOS: ${{ secrets.IOS_BUILD_PROVISION_PROFILE_BASE64 != '' && secrets.IOS_EXPORT_OPTIONS_PLIST != '' }}",
    "          HAS_ANDROID: ${{ secrets.ANDROID_KEYSTORE != '' && secrets.KEYSTORE_PASSWORD != '' && secrets.KEY_ALIAS != '' }}",
    ...demoPlanEnv,
    "        run: |",
    '          if [ "$EVENT" = "workflow_dispatch" ]; then',
    "            ios=$ASKED_IOS; android=$ASKED_ANDROID",
    '          elif [ "$EVENT" = "pull_request" ] && [ "$MERGED" != "true" ]; then',
    "            ios=false; android=false",
    "          else",
    "            ios=$HAS_IOS; android=$HAS_ANDROID",
    '            [ "$ios" = "true" ] || echo "::notice::iOS skipped: this repo has no iOS signing secrets, so the game is not set up for the App Store."',
    '            [ "$android" = "true" ] || echo "::notice::Android skipped: this repo has no Android keystore secrets, so the game is not set up for Google Play."',
    "          fi",
    '          echo "ios=$ios" >> "$GITHUB_OUTPUT"',
    '          echo "android=$android" >> "$GITHUB_OUTPUT"',
    ...demoPlanRun,
    "",
    "  ios:",
    "    needs: plan",
    "    if: needs.plan.outputs.ios == 'true'",
    "    uses: Bible-Games-Project/bgp-admin/.github/workflows/deploy-ios.yml@main",
    "    with:",
    "      marketing-version: ${{ inputs.marketing_version }}",
    `      bundle-identifier: ${JSON.stringify(iosBundleId ?? bundleId)}`,
    "      submit-for-review: ${{ inputs.production == true }}",
    "      release-notes: ${{ inputs.release_notes }}",
    "    secrets:",
    "      IOS_TEAM_ID: ${{ secrets.IOS_TEAM_ID }}",
    "      IOS_BUILD_CERTIFICATE_BASE64: ${{ secrets.IOS_BUILD_CERTIFICATE_BASE64 }}",
    "      IOS_P12_PASSWORD: ${{ secrets.IOS_P12_PASSWORD }}",
    "      IOS_BUILD_PROVISION_PROFILE_BASE64: ${{ secrets.IOS_BUILD_PROVISION_PROFILE_BASE64 }}",
    "      IOS_KEYCHAIN_PASSWORD: ${{ secrets.IOS_KEYCHAIN_PASSWORD }}",
    "      IOS_EXPORT_OPTIONS_PLIST: ${{ secrets.IOS_EXPORT_OPTIONS_PLIST }}",
    "      APP_STORE_CONNECT_API_KEY_ID: ${{ secrets.APP_STORE_CONNECT_API_KEY_ID }}",
    "      APP_STORE_CONNECT_ISSUER_ID: ${{ secrets.APP_STORE_CONNECT_ISSUER_ID }}",
    "      APP_STORE_CONNECT_API_KEY_BASE64: ${{ secrets.APP_STORE_CONNECT_API_KEY_BASE64 }}",
    "",
    "  android:",
    "    needs: plan",
    "    if: needs.plan.outputs.android == 'true'",
    "    uses: Bible-Games-Project/bgp-admin/.github/workflows/deploy-android.yml@main",
    "    with:",
    `      package-name: ${bundleId}`,
    "      marketing-version: ${{ inputs.marketing_version }}",
    "      skip-upload: ${{ inputs.generate_aab_only == true }}",
    "      play-track: ${{ inputs.production == true && 'production' || 'internal' }}",
    "      release-notes: ${{ inputs.release_notes }}",
    "    secrets:",
    "      ANDROID_KEYSTORE: ${{ secrets.ANDROID_KEYSTORE }}",
    "      KEYSTORE_PASSWORD: ${{ secrets.KEYSTORE_PASSWORD }}",
    "      KEY_ALIAS: ${{ secrets.KEY_ALIAS }}",
    "      GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: ${{ secrets.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON }}",
    "",
    ...demoJob,
    "  notify:",
    `    needs: ${builds}`,
    "    if: |",
    notifyIf,
    "    uses: Bible-Games-Project/bgp-admin/.github/workflows/notify-telegram.yml@main",
    "    with:",
    "      ios-result: ${{ needs.ios.result }}",
    "      android-result: ${{ needs.android.result }}",
    ...(demo ? ["      android-demo-result: ${{ needs.android-demo.result }}"] : []),
    `      app-name: ${JSON.stringify(appName)}`,
    "    secrets:",
    "      TELEGRAM_BOT_TOKEN: ${{ secrets.TELEGRAM_BOT_TOKEN }}",
    "      TELEGRAM_CHAT_ID: ${{ secrets.TELEGRAM_CHAT_ID }}",
    "",
    "  tag:",
    `    needs: ${builds}`,
    tagIf,
    "    permissions:",
    "      contents: write",
    "    uses: Bible-Games-Project/bgp-admin/.github/workflows/tag-release.yml@main",
    "",
  ].join("\n");
}

// Not every app wants a Cloudflare Pages preview: a repo that came from Lovable already
// previews there, and pointing this workflow at a Pages project nobody created means a
// failed run on every single push. Stored as a setup-step row rather than a column on
// `apps` so turning it off needs no database migration.
export const PREVIEW_DISABLED_STEP = "preview_disabled";

async function isPreviewDisabled(supabase: any, appId: string) {
  const { data } = await supabase
    .from("app_setup_steps")
    .select("step_key")
    .eq("app_id", appId)
    .eq("step_key", PREVIEW_DISABLED_STEP)
    .maybeSingle();
  return !!data;
}

export const checkPreviewDeployWorkflow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    // A web game's repo, or the project of an RPG Maker game, which the Build chat edits
    // and previews too (app-kind.ts buildRepoOf).
    const { data: row, error } = await context.supabase
      .from("apps")
      .select("*")
      .eq("id", data.appId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("App not found");
    const repo = buildRepoOf(row);
    if (!repo) throw new Error(NOT_A_WEB_GAME_MESSAGE);
    const branch = row.default_ref || "main";
    const url = `https://api.github.com/repos/${repo.owner}/${repo.repo}/contents/${PREVIEW_WORKFLOW_PATH}?ref=${encodeURIComponent(branch)}`;
    const res = await fetch(url, { headers: githubHeaders() });
    // A file committed by an older bgp-admin can break later: the first generator relied
    // on cloudflare/pages-action, which GitHub no longer serves.
    const outdated = res.ok && (await readBase64File(res)) !== previewWorkflowYamlFor(repo.engine);
    const disabled = await isPreviewDisabled(context.supabase, data.appId);
    // Only an app whose repo runs preview-deploy.yml has a Pages site; for any other the
    // address doesn't exist, so the console shows no preview link at all. bgp-admin
    // itself deploys to Workers, not Pages.
    const hasPreview = res.ok && !disabled && !isSelfRepo(repo.owner, repo.repo);
    return {
      exists: res.ok,
      outdated,
      disabled,
      previewUrl: hasPreview ? `https://bgp-${repo.repo}.pages.dev` : null,
    };
  });

export const setPreviewDeployEnabled = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid(), enabled: z.boolean() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);

    if (data.enabled) {
      const { error } = await context.supabase
        .from("app_setup_steps")
        .delete()
        .eq("app_id", data.appId)
        .eq("step_key", PREVIEW_DISABLED_STEP);
      if (error) throw new Error(error.message);
      return { enabled: true, workflowRemoved: false };
    }

    const { error } = await context.supabase.from("app_setup_steps").upsert({
      app_id: data.appId,
      step_key: PREVIEW_DISABLED_STEP,
      completed_by: context.userId,
      completed_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);

    // Leaving the workflow in place would keep failing on every push, which is the whole
    // reason for switching this off. Delete it if it is there.
    const branch = app.default_ref || "main";
    const apiUrl = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/contents/${PREVIEW_WORKFLOW_PATH}`;
    const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
      headers: githubHeaders(),
    });
    if (!getRes.ok) return { enabled: false, workflowRemoved: false };

    const existing = (await getRes.json()) as any;
    const delRes = await fetch(apiUrl, {
      method: "DELETE",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "chore: remove Cloudflare Pages preview workflow via bgp-admin",
        sha: existing.sha,
        branch,
      }),
    });
    if (!delRes.ok) {
      const text = await delRes.text();
      throw new Error(
        `Preview turned off, but the workflow file could not be deleted: ${delRes.status} ${text.slice(0, 200)}`,
      );
    }
    return { enabled: false, workflowRemoved: true };
  });

export const createPreviewDeployWorkflow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    assertNotSelfRepo(app, "preview-deploy");
    const branch = app.default_ref || "main";
    const result = await commitPreviewWorkflow({
      owner: app.github_owner,
      repo: app.github_repo,
      branch,
    });
    return { ...result, message: "preview-deploy.yml created successfully." };
  });

export const generateAndroidAab = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    const branch = app.default_ref || "main";

    const dispatchRes = await fetch(
      `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/actions/workflows/deploy.yml/dispatches`,
      {
        method: "POST",
        headers: { ...githubHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          ref: branch,
          inputs: { deploy_android: true, generate_aab_only: true },
        }),
      },
    );

    if (!dispatchRes.ok) {
      const text = await dispatchRes.text();
      throw new Error(
        `Failed to dispatch AAB generation: ${dispatchRes.status} ${text.slice(0, 200)}`,
      );
    }

    await new Promise((r) => setTimeout(r, 4000));

    const runsUrl = `https://api.github.com/repos/${app.github_owner}/${app.github_repo}/actions/workflows/deploy.yml/runs?branch=${encodeURIComponent(branch)}&per_page=5`;
    const timeout = Date.now() + 15 * 60 * 1000;

    while (Date.now() < timeout) {
      const runsRes = await fetch(runsUrl, { headers: githubHeaders() });
      if (runsRes.ok) {
        const runs = (await runsRes.json()) as any;
        const run = runs.workflow_runs?.[0];
        if (run) {
          if (run.status === "completed") {
            return {
              success: run.conclusion === "success",
              runUrl: run.html_url as string,
              message:
                run.conclusion === "success"
                  ? "AAB generated. Download the artifact from the GitHub Actions run."
                  : `Run ended with: ${run.conclusion}`,
            };
          }
          if (run.status !== "queued" && run.status !== "in_progress") {
            return {
              success: false,
              runUrl: run.html_url as string,
              message: `Unexpected status: ${run.status}`,
            };
          }
        }
      }
      await new Promise((r) => setTimeout(r, 10000));
    }

    throw new Error("Timeout waiting for AAB generation.");
  });

export const setupCapacitor = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) => z.object({ appId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const app = await loadApp(context.supabase, data.appId);
    assertNotSelfRepo(app, "capacitor");

    if (!app.bundle_id) {
      throw new Error(
        "Bundle ID is required. Set it in the General tab before running Capacitor setup.",
      );
    }

    const branch = app.default_ref || "main";

    const repoProblem = await findRepoProblem({
      owner: app.github_owner,
      repo: app.github_repo,
      branch,
      fieldsOnGeneralTab: true,
    });
    if (repoProblem) throw new Error(repoProblem);

    const dispatchedAt = new Date().toISOString();

    const workflowUrl = `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/workflows/setup-capacitor.yml/dispatches`;
    const workflowRes = await fetch(workflowUrl, {
      method: "POST",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        ref: "main",
        inputs: {
          github_owner: app.github_owner,
          github_repo: app.github_repo,
          branch,
          bundle_id: app.bundle_id,
          app_name: app.name,
          pat: process.env.GITHUB_PAT ?? "",
        },
      }),
    });

    if (!workflowRes.ok) {
      const text = await workflowRes.text();
      throw new Error(`Failed to trigger Capacitor setup workflow: ${workflowRes.status} ${text}`);
    }

    // Wait for GitHub to register the run
    await new Promise((r) => setTimeout(r, 4000));

    // Locate the workflow run that was just dispatched
    const runsUrl = `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/workflows/setup-capacitor.yml/runs?per_page=5&created=>=${dispatchedAt.substring(0, 19)}Z`;
    let runId: number | null = null;

    for (let attempt = 0; attempt < 6; attempt++) {
      const runsRes = await fetch(runsUrl, { headers: githubHeaders() });
      if (runsRes.ok) {
        const runsData = (await runsRes.json()) as any;
        const match = (runsData.workflow_runs ?? []).find(
          (r: any) => new Date(r.created_at) >= new Date(dispatchedAt),
        );
        if (match) {
          runId = match.id;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 3000));
    }

    if (!runId) {
      throw new Error(
        "Capacitor setup workflow was triggered but could not locate the run. Check GitHub Actions for status.",
      );
    }

    // Poll until complete (10-minute timeout)
    const pollTimeoutMs = 10 * 60 * 1000;
    const pollIntervalMs = 8000;
    const pollStart = Date.now();
    let conclusion: string | null = null;

    while (Date.now() - pollStart < pollTimeoutMs) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
      const runRes = await fetch(
        `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
        { headers: githubHeaders() },
      );
      if (!runRes.ok) continue;
      const runData = (await runRes.json()) as any;
      if (runData.status === "completed") {
        conclusion = runData.conclusion;
        break;
      }
    }

    if (!conclusion) {
      throw new Error(
        `Capacitor setup workflow timed out after 10 minutes. Check run: https://github.com/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
      );
    }

    if (conclusion !== "success") {
      const jobsRes = await fetch(
        `https://api.github.com/repos/Bible-Games-Project/bgp-admin/actions/runs/${runId}/jobs`,
        { headers: githubHeaders() },
      );
      let failedStep = "";
      if (jobsRes.ok) {
        const jobsData = (await jobsRes.json()) as any;
        const failedJob = (jobsData.jobs ?? []).find((j: any) => j.conclusion !== "success");
        if (failedJob) {
          const failedStepObj = (failedJob.steps ?? []).find(
            (s: any) => s.conclusion !== "success" && s.conclusion !== null,
          );
          if (failedStepObj) failedStep = ` Failed step: "${failedStepObj.name}".`;
        }
      }
      throw new Error(
        `Capacitor setup workflow failed (${conclusion}).${failedStep} See: https://github.com/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
      );
    }

    return {
      success: true,
      runUrl: `https://github.com/Bible-Games-Project/bgp-admin/actions/runs/${runId}`,
      message:
        "Capacitor set up successfully. The ios/ and android/ native projects have been added to the repository.",
    };
  });
