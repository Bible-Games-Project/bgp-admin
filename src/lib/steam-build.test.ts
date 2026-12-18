import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RPGMAKER_CHECK_SCRIPT } from "@/lib/rpgmaker-check";
import {
  NWJS,
  STEAM_FAILURES,
  STEAM_SECRETS,
  buildSteamUploadWorkflowYaml,
  normalizeSteamCode,
  readOnlyZipEntry,
  signInScript,
  steamFailuresFromLog,
  steamBuildFor,
  steamUploadState,
  uploadScript,
  type SteamRun,
} from "@/lib/steam-build";

const djg = steamBuildFor(2138140)!;

const run = (over: Partial<SteamRun> = {}): SteamRun => ({
  id: 1,
  title: "Upload to Steam (beta)",
  status: "completed",
  conclusion: "success",
  createdAt: "2026-11-30T19:00:00Z",
  url: "https://github.com/x/y/actions/runs/1",
  ...over,
});

const connected = new Set([
  STEAM_SECRETS.username,
  STEAM_SECRETS.session,
  STEAM_SECRETS.sessionKey,
]);
const firstLogin = new Set([
  STEAM_SECRETS.username,
  STEAM_SECRETS.password,
  STEAM_SECRETS.sessionKey,
]);

describe("which games", () => {
  test("only Didactic Jesus Game, built from the Android app's repo", () => {
    expect(djg.repo).toBe("didactic-jesus-game-android");
    expect(steamBuildFor(2298350)).toBeNull(); // The Lost Sheep: Unity
    expect(steamBuildFor(null)).toBeNull();
  });
});

describe("workflow", () => {
  const yaml = buildSteamUploadWorkflowYaml(djg, RPGMAKER_CHECK_SCRIPT);

  test("uses the depots and launch names Steam has for the game", () => {
    expect(yaml).toContain('"AppID" "2138140"');
    expect(yaml).toContain('"2138141" { "FileMapping" { "LocalPath" "windows/*"');
    expect(yaml).toContain('"2138142" { "FileMapping" { "LocalPath" "mac/*"');
    expect(yaml).toContain("out/windows/DidacticJesusGame.exe");
    expect(yaml).toContain('app="out/mac/Game.app"');
  });

  test("downloads a pinned NW.js and checks it", () => {
    expect(yaml).toContain(`https://dl.nwjs.io/v${NWJS.version}/nwjs-v${NWJS.version}-$target.zip`);
    expect(yaml).toContain(`${NWJS.sha256["win-x64"]}  nwjs-win-x64.zip`);
    expect(yaml).toContain(`${NWJS.sha256["osx-x64"]}  nwjs-osx-x64.zip`);
  });

  test("never sets the default branch live and keeps NW.js's manifest name", () => {
    expect(yaml).toContain('case "$INPUT_BRANCH" in ""|default|public)');
    expect(yaml).toContain('p.name = "rmmz-game"');
  });

  test("reads every Steam secret and reports failures with the titles the console reads", () => {
    for (const name of Object.values(STEAM_SECRETS)) expect(yaml).toContain(`secrets.${name}`);
    for (const title of Object.values(STEAM_FAILURES)) expect(yaml).toContain(`title=${title}::`);
  });

  test("GitHub expressions only where GitHub should expand them", () => {
    const expressions = yaml.match(/\$\{\{[^}]*\}\}/g) ?? [];
    for (const e of expressions)
      expect(e).toMatch(/inputs\.|secrets\.|steps\.|runner\.temp|needs\./);
  });
});

describe("panel state", () => {
  test("no account", () => {
    expect(steamUploadState({ secrets: new Set(), runs: [], annotations: [] }).kind).toBe(
      "not-connected",
    );
  });

  test("a run going", () => {
    const s = steamUploadState({
      secrets: firstLogin,
      runs: [run({ title: "Sign in to Steam", status: "in_progress", conclusion: null })],
      annotations: [],
    });
    expect(s).toMatchObject({ kind: "running", login: true });
  });

  test("Steam emailed a code, or refused it", () => {
    const failed = run({ title: "Sign in to Steam", conclusion: "failure" });
    expect(
      steamUploadState({
        secrets: firstLogin,
        runs: [failed],
        annotations: [{ title: STEAM_FAILURES.code, message: "…", level: "failure" }],
      }),
    ).toMatchObject({ kind: "needs-code", badCode: false });
    expect(
      steamUploadState({
        secrets: firstLogin,
        runs: [failed],
        annotations: [{ title: STEAM_FAILURES.badCode, message: "…", level: "failure" }],
      }),
    ).toMatchObject({ kind: "needs-code", badCode: true });
  });

  test("wrong password, or the session ran out", () => {
    const s = steamUploadState({
      secrets: connected,
      runs: [run({ conclusion: "failure" })],
      annotations: [
        { title: STEAM_FAILURES.signIn, message: "Steam asks to sign in again", level: "failure" },
      ],
    });
    expect(s).toMatchObject({ kind: "needs-password", reason: "Steam asks to sign in again" });
  });

  test("ready, with the last upload's build", () => {
    const s = steamUploadState({
      secrets: connected,
      runs: [run({ id: 3 }), run({ id: 2, title: "Sign in to Steam" })],
      annotations: [
        {
          title: "steam-build",
          message: "BuildID 20999001 is live on the beta branch.",
          level: "notice",
        },
      ],
    });
    expect(s).toMatchObject({ kind: "ready", lastBuildId: "20999001", lastError: null });
  });

  test("a failed build says why, even without a Steam title", () => {
    const s = steamUploadState({
      secrets: connected,
      runs: [run({ conclusion: "failure" })],
      annotations: [{ title: "", message: "data/Map003.json is not valid JSON", level: "failure" }],
    });
    expect(s).toMatchObject({ kind: "ready", lastError: "data/Map003.json is not valid JSON" });
  });

  test("a sign-in that failed without saying why never offers the upload", () => {
    const s = steamUploadState({
      secrets: firstLogin,
      runs: [run({ title: "Sign in to Steam", conclusion: "failure" })],
      annotations: [
        { title: "", message: "Process completed with exit code 1.", level: "failure" },
      ],
    });
    expect(s).toMatchObject({ kind: "needs-password" });
    expect(s.kind === "needs-password" && s.reason).toContain("sign in");
  });

  test("signed in, nothing uploaded yet", () => {
    const s = steamUploadState({
      secrets: connected,
      runs: [run({ title: "Sign in to Steam" })],
      annotations: [],
    });
    expect(s).toMatchObject({ kind: "ready", last: null });
  });
});

describe("session artifact", () => {
  const dir = mkdtempSync(join(tmpdir(), "steam-zip-"));
  writeFileSync(join(dir, "session.enc"), "U2FsdGVkX1+abc==".repeat(40));

  for (const [label, flag] of [
    ["stored", "-0"],
    ["deflated", "-9"],
  ] as const) {
    test(`reads a ${label} zip`, async () => {
      const zipPath = join(dir, `${label}.zip`);
      const r = Bun.spawnSync(["zip", "-q", "-j", flag, zipPath, join(dir, "session.enc")]);
      expect(r.exitCode).toBe(0);
      const entry = await readOnlyZipEntry(new Uint8Array(readFileSync(zipPath)));
      expect(entry.name).toBe("session.enc");
      expect(new TextDecoder().decode(entry.data)).toBe("U2FsdGVkX1+abc==".repeat(40));
    });
  }

  test("refuses what isn't a zip", async () => {
    await expect(
      readOnlyZipEntry(new TextEncoder().encode("not a zip at all, just some text here")),
    ).rejects.toThrow();
  });
});

test("Steam Guard codes", () => {
  expect(normalizeSteamCode(" 4f7kd ")).toBe("4F7KD");
  expect(normalizeSteamCode("4F7")).toBeNull();
});

describe("Steam failures in a job log", () => {
  // From a real run: steamcmd's last line leaves a colour code, and the script's own source
  // (with its echo "::error …" lines) is printed before it runs.
  const log = [
    '2026-12-09T10:17:19.0695284Z \x1b[36;1m    echo "::error title=steam-rate-limit::Steam has had too many sign-ins from GitHub for now. Try again in an hour."\x1b[0m',
    '2026-12-09T10:17:19.0697693Z \x1b[36;1m    echo "::error title=steam-code::Steam emailed a Steam Guard code to the account\'s address."\x1b[0m',
    "2026-12-09T10:17:22.6710520Z \x1b[0mERROR (Account Logon Denied)",
    "2026-12-09T10:17:22.6745446Z \x1b[0m::error title=steam-code::Steam emailed a Steam Guard code to the account's address.",
    "2026-12-09T10:17:22.6755812Z ##[error]Process completed with exit code 1.",
  ].join("\r\n");

  test("finds the printed one, not the script's source", () => {
    expect(steamFailuresFromLog(log)).toEqual([
      {
        title: STEAM_FAILURES.code,
        message: "Steam emailed a Steam Guard code to the account's address.",
        level: "failure",
      },
    ]);
  });

  test("so the panel asks for the code", () => {
    expect(
      steamUploadState({
        secrets: firstLogin,
        runs: [run({ title: "Sign in to Steam", conclusion: "failure" })],
        annotations: steamFailuresFromLog(log),
      }),
    ).toMatchObject({ kind: "needs-code", badCode: false });
  });

  test("the workflow starts its errors on a clean line", () => {
    const yaml = buildSteamUploadWorkflowYaml(djg, RPGMAKER_CHECK_SCRIPT);
    expect(yaml).toContain("printf '\\033[0m\\n'");
  });
});

describe("signed-in check", () => {
  // The script's own grep line, run by bash against steamcmd logs from real runs.
  const check = signInScript()
    .find((l) => l.includes("STEAM_SIGNED_IN") || l.includes("Waiting for user info"))!
    .trim();
  const signedIn = (log: string) => {
    const file = join(mkdtempSync(join(tmpdir(), "steam-login-")), "login.log");
    writeFileSync(file, log);
    return Bun.spawnSync(["bash", "-c", check], { env: { log: file } }).exitCode === 0;
  };
  const E = "\x1b[0m";

  test("newer steamcmd: other waits between «Waiting for user info...» and its OK", () => {
    expect(
      signedIn(
        `${E}\x1b[1mSteam Guard code provided.\n` +
          `${E}Logging in user 'x' [U:1:0] to Steam Public...${E}OK\n` +
          `${E}Waiting for client config...${E}OK\n` +
          `${E}Waiting for user info...${E}Waiting for compat in post-logon took: 0.098725sOK\n` +
          `${E}Unloading Steam API...${E}OK\n`,
      ),
    ).toBe(true);
  });

  test("steamcmd of 2026-12-17: the OK on the line after the other waits (signed in from the session)", () => {
    expect(
      signedIn(
        `${E}\x1b[1mLogging in using cached credentials.\n` +
          `${E}Logging in user 'x' [U:1:1258260404] to Steam Public...${E}OK\n` +
          `${E}Waiting for client config...${E}OK\n` +
          `${E}Waiting for user info...${E}Waiting for compat in post-logon took: 0.097992sroaming config store loaded successfully - 230 bytes.\n` +
          `OK\n` +
          `${E}Unloading Steam API...${E}OK\n${E}${E}`,
      ),
    ).toBe(true);
  });

  test("a FAILED user info is not signed in, even with a later OK", () => {
    expect(
      signedIn(
        `${E}Waiting for client config...${E}OK\n` +
          `${E}Waiting for user info...${E}FAILED (Timeout)\n` +
          `${E}Unloading Steam API...${E}OK\n`,
      ),
    ).toBe(false);
    expect(
      signedIn(
        `Waiting for user info...FAILED (No Connection) TOKEN OK\nUnloading Steam API...OK\n`,
      ),
    ).toBe(false);
  });

  test("older steamcmd: OK right after", () => {
    expect(signedIn(`Waiting for client config...OK\nWaiting for user info...OK\n`)).toBe(true);
  });

  test("Steam asking for a Steam Guard code is not signed in", () => {
    expect(
      signedIn(
        `${E}Logging in user 'x' [U:1:0] to Steam Public...${E}\n` +
          "This computer has not been authenticated for your account using Steam Guard.\n" +
          `${E}ERROR (Account Logon Denied)\n${E}Unloading Steam API...${E}OK\n`,
      ),
    ).toBe(false);
  });
});

describe("upload step", () => {
  // The step's script run by bash -e (as GitHub runs it) with a stand-in steamcmd that prints
  // what Steam printed on 2026-12-18 for a build set live on a branch that doesn't exist.
  const E = "\x1b[0m";
  const head = `${E}Waiting for user info...${E}OK\n${E}[2026-12-18 13:24:12]: Starting AppID 2138140 build (flags 0x0).\n${E}Uploading content...\n`;
  const commitFailed = `${head}${E}[2026-12-18 13:25:13]: ERROR! Failed to commit build for AppID 2138140 : Failure\n\n${E}Unloading Steam API...${E}OK\n${E}`;
  const done = (id: string) =>
    `${head}${E}[2026-12-18 13:26:40]: Successfully finished AppID 2138140 build (BuildID ${id}).\n${E}Unloading Steam API...${E}OK\n${E}`;
  const denied = `${head}${E}ERROR! Failed to start upload : Access Denied\n${E}`;

  const runStep = (withLive: string, withoutLive: string) => {
    const tmp = mkdtempSync(join(tmpdir(), "steam-upload-"));
    const bin = join(tmp, "bin");
    Bun.spawnSync([
      "mkdir",
      "-p",
      bin,
      join(tmp, "steam-build"),
      join(tmp, "pkg/windows"),
      join(tmp, "pkg/mac"),
    ]);
    Bun.spawnSync([
      "tar",
      "-czf",
      join(tmp, "steam-build/steam-build.tgz"),
      "-C",
      join(tmp, "pkg"),
      "windows",
      "mac",
    ]);
    writeFileSync(join(tmp, "live.txt"), withLive);
    writeFileSync(join(tmp, "nolive.txt"), withoutLive);
    // steamcmd: the vdf is the argument after +run_app_build; exits 6 on a failure, as Steam's.
    writeFileSync(
      join(bin, "steamcmd"),
      [
        "#!/bin/bash",
        'while [ "$1" != "+run_app_build" ]; do shift; done',
        'cp "$2" "$RUNNER_TEMP/seen-$(basename "$2")"',
        'if grep -q SetLive "$2"; then out="$RUNNER_TEMP/live.txt"; else out="$RUNNER_TEMP/nolive.txt"; fi',
        'cat "$out"',
        'grep -q "Successfully finished" "$out" || exit 6',
      ].join("\n"),
      { mode: 0o755 },
    );
    writeFileSync(join(bin, "timeout"), '#!/bin/bash\nshift\nexec "$@"\n', { mode: 0o755 });
    const script = uploadScript(djg).join("\n");
    const r = Bun.spawnSync(["bash", "-e", "-c", script], {
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        RUNNER_TEMP: tmp,
        STEAM_USERNAME: "builder",
        INPUT_BRANCH: "beta",
        INPUT_DESCRIPTION: 'Added "languages".\nAdded an arrow.',
        GITHUB_SHA: "c79607bf267eb74e51f748f17392b8f2207c3eab",
      },
    });
    const vdf = (name: string) => {
      try {
        return readFileSync(join(tmp, `seen-${name}`), "utf8");
      } catch {
        return null;
      }
    };
    return { code: r.exitCode, out: r.stdout.toString(), vdf };
  };

  test("goes live on the branch", () => {
    const r = runStep(done("20999001"), "");
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "::notice title=steam-build::BuildID 20999001 is live on the beta branch.",
    );
    expect(r.vdf("app_build.vdf")).toContain('"SetLive" "beta"');
    expect(r.vdf("app_build_nolive.vdf")).toBeNull();
  });

  test("the description is one line with no quotes, so the vdf stays valid", () => {
    const r = runStep(done("1"), "");
    expect(r.vdf("app_build.vdf")).toContain('"Desc" "Added languages. Added an arrow."');
  });

  test("Steam won't commit it on the branch: uploaded again without going live, and says so", () => {
    const r = runStep(commitFailed, done("20999002"));
    expect(r.code).toBe(0);
    expect(r.vdf("app_build_nolive.vdf")).not.toContain("SetLive");
    expect(r.out).toContain(
      `::warning title=${STEAM_FAILURES.notLive}::BuildID 20999002 is on Steamworks, but Steam did not set it live on the beta branch.`,
    );
    expect(r.out).toContain("::notice title=steam-build::BuildID 20999002 is on Steamworks");
  });

  test("a failure says Steam's reason instead of stopping at steamcmd's exit code", () => {
    const r = runStep(denied, "");
    expect(r.code).toBe(1);
    expect(r.vdf("app_build_nolive.vdf")).toBeNull();
    expect(r.out).toMatch(
      /\n::error title=steam-upload::Steam did not take the build\. ERROR! Failed to start upload : Access Denied/,
    );
  });

  test("still failing without going live: says why", () => {
    const r = runStep(commitFailed, commitFailed);
    expect(r.code).toBe(1);
    expect(r.out).toContain("::error title=steam-upload::Steam did not take the build. ");
    expect(r.out).toContain("Failed to commit build for AppID 2138140");
  });

  test("the panel tells the build is on Steamworks but not on the branch", () => {
    const s = steamUploadState({
      secrets: connected,
      runs: [run({ id: 3 })],
      annotations: [
        {
          title: STEAM_FAILURES.notLive,
          message:
            "BuildID 20999002 is on Steamworks, but Steam did not set it live on the beta branch.",
          level: "warning",
        },
        {
          title: "steam-build",
          message: "BuildID 20999002 is on Steamworks, not live on a branch.",
          level: "notice",
        },
      ],
    });
    expect(s).toMatchObject({
      kind: "ready",
      lastBuildId: "20999002",
      lastError: null,
      notLive: true,
    });
  });
});
