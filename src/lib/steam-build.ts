// Uploading a game to Steam from the console. Pure (no network), so the workflow and the way
// the console reads its runs can be tested; steam-upload.functions.ts does the GitHub calls.
//
// How it works, end to end:
// - The console writes .github/workflows/steam-upload.yml into the repo the Steam build is
//   made from and starts it. A macOS runner builds the game (bun run build → dist/), wraps it
//   in NW.js for Windows and for Mac, and an Ubuntu runner uploads both with steamcmd to one
//   Steam branch (beta). Making that build public stays on Steamworks: Steam asks for a
//   confirmation on the owner's phone for the default branch, whoever sets it.
// - Signing in: steamcmd needs a Steam account. The first time, the console stores its name
//   and password as repo secrets and runs the workflow in "login" mode; Steam answers by
//   emailing a Steam Guard code, which the person types in the console, and a second login
//   run with that code works. That run leaves steamcmd's session (its config.vdf), encrypted
//   with a random key that only lives in the repo's secrets, as a short-lived artifact. The
//   console copies it, still encrypted, into the STEAM_SESSION secret and deletes the
//   password. Every later run signs in with the session alone and leaves a fresher one.
//
// Only Didactic Jesus Game for now (Pau, 2026-11-30): RPG Maker MZ runs in NW.js as it is.
// The Lost Sheep is Unity and too big to build on GitHub's machines.

export type SteamBuildConfig = {
  /** Steam App ID. */
  appId: number;
  /** The game's name, for the Mac app and the build description. */
  title: string;
  /** The repo the Steam build is made from: `bun run build` there leaves the game in dist/. */
  owner: string;
  repo: string;
  windowsDepot: number;
  macDepot: number;
  /** What Steam launches, as set in Steamworks → Installation → General. */
  windowsExe: string;
  macApp: string;
  /** NW.js's manifest name. It must not change: NW.js keeps some player data under it. */
  manifestName: string;
};

/**
 * Games whose Steam build the console makes, by Steam App ID. Didactic Jesus Game is built
 * from the Android app's repo, the copy Joan edits (decided 2026-11-30); its launch options
 * and depots are the ones Steam publishes for app 2138140.
 */
export const STEAM_BUILDS: Record<number, SteamBuildConfig> = {
  2138140: {
    appId: 2138140,
    title: "Didactic Jesus Game",
    owner: "Bible-Games-Project",
    repo: "didactic-jesus-game-android",
    windowsDepot: 2138141,
    macDepot: 2138142,
    windowsExe: "DidacticJesusGame.exe",
    macApp: "Game.app",
    manifestName: "rmmz-game",
  },
};

export function steamBuildFor(steamAppId: number | null | undefined): SteamBuildConfig | null {
  return steamAppId != null ? (STEAM_BUILDS[steamAppId] ?? null) : null;
}

/** The Steam branch builds go live on. The default branch is set by hand on Steamworks. */
export const STEAM_UPLOAD_BRANCH = "beta";

export const STEAM_WORKFLOW_FILE = "steam-upload.yml";
export const STEAM_WORKFLOW_PATH = `.github/workflows/${STEAM_WORKFLOW_FILE}`;
export const STEAM_SESSION_ARTIFACT = "steam-session";

export const STEAM_SECRETS = {
  username: "STEAM_USERNAME",
  password: "STEAM_PASSWORD",
  code: "STEAM_GUARD_CODE",
  session: "STEAM_SESSION",
  sessionKey: "STEAM_SESSION_KEY",
} as const;

/** NW.js release the game runs in, pinned with the checksums nwjs.io publishes for it. */
export const NWJS = {
  version: "0.121.0",
  sha256: {
    "win-x64": "3b211cec7b6bb487a4cff75599eefd7a4bcdb012b0a2688d533fcf3b3ffea05d",
    "osx-x64": "2603757f2831fa4614aba0c878560dcbc80039680ebc469c338330995093cb4a",
  },
} as const;

/**
 * Why a run failed, as the workflow tells it: an error annotation whose title is one of these.
 * Kept here so the workflow and the console agree on them.
 */
export const STEAM_FAILURES = {
  /** Steam emailed a Steam Guard code and the run had none. */
  code: "steam-code",
  /** The code typed was wrong or too old. */
  badCode: "steam-bad-code",
  password: "steam-password",
  rateLimit: "steam-rate-limit",
  /** No working session and no password: sign in again. */
  signIn: "steam-signin",
  build: "steam-build",
  upload: "steam-upload",
  /** The build is on Steamworks but Steam wouldn't set it live on the branch. */
  notLive: "steam-not-live",
} as const;
export type SteamFailure = (typeof STEAM_FAILURES)[keyof typeof STEAM_FAILURES];

/**
 * Builds the game and wraps it in NW.js on a macOS runner (ditto keeps the Mac app's
 * symlinks, and codesign re-signs it after the game is put inside). Leaves steam-build.tgz
 * with windows/ and mac/, the two depots' contents.
 */
export function packageScript(cfg: SteamBuildConfig): string[] {
  const v = NWJS.version;
  return [
    "set -euo pipefail",
    "bun install",
    "bun run build",
    'test -f dist/index.html || { echo "::error title=' +
      STEAM_FAILURES.build +
      '::bun run build left no dist/index.html, so there is no game to put on Steam."; exit 1; }',
    'cp "$RUNNER_TEMP/check-game.cjs" dist/ && (cd dist && node check-game.cjs) && rm dist/check-game.cjs',
    'work="$RUNNER_TEMP/nwjs" && mkdir -p "$work/out/windows" "$work/out/mac"',
    // The NW.js manifest: the repo's package.json without what only the stores' build uses.
    "node -e '" +
      'const p = require("./package.json");' +
      'for (const k of ["scripts", "dependencies", "devDependencies", "version", "private"]) delete p[k];' +
      `p.name = ${JSON.stringify(cfg.manifestName)};` +
      'p.main = p.main || "index.html";' +
      'require("fs").writeFileSync(process.argv[1], JSON.stringify(p, null, 2) + "\\n");' +
      '\' "$work/package.json"',
    'cd "$work"',
    `for target in win-x64 osx-x64; do`,
    `  curl -fsSL -o "nwjs-$target.zip" "https://dl.nwjs.io/v${v}/nwjs-v${v}-$target.zip"`,
    "done",
    `echo "${NWJS.sha256["win-x64"]}  nwjs-win-x64.zip" | shasum -a 256 -c -`,
    `echo "${NWJS.sha256["osx-x64"]}  nwjs-osx-x64.zip" | shasum -a 256 -c -`,
    // Windows: the game's files next to nw.exe, renamed to what Steam launches.
    "unzip -q nwjs-win-x64.zip",
    `cp -R nwjs-v${v}-win-x64/. out/windows/`,
    `mv out/windows/nw.exe ${JSON.stringify("out/windows/" + cfg.windowsExe)}`,
    'cp -R "$GITHUB_WORKSPACE/dist/." out/windows/',
    "cp package.json out/windows/",
    // Mac: the game inside the app, as app.nw.
    "ditto -x -k nwjs-osx-x64.zip .",
    `app=${JSON.stringify("out/mac/" + cfg.macApp)}`,
    `ditto nwjs-v${v}-osx-x64/nwjs.app "$app"`,
    'mkdir -p "$app/Contents/Resources/app.nw"',
    'cp -R "$GITHUB_WORKSPACE/dist/." "$app/Contents/Resources/app.nw/"',
    'cp package.json "$app/Contents/Resources/app.nw/"',
    `plutil -replace CFBundleName -string ${JSON.stringify(cfg.title)} "$app/Contents/Info.plist"`,
    `plutil -replace CFBundleDisplayName -string ${JSON.stringify(cfg.title)} "$app/Contents/Info.plist"`,
    'codesign --force --deep --sign - "$app"',
    'tar -C out -czf "$RUNNER_TEMP/steam-build.tgz" windows mac',
    "du -sh out/windows out/mac",
  ];
}

/**
 * grep -E pattern, over the steamcmd log joined into one line, for a log that ended signed in:
 * "Waiting for user info..." and then its OK, with any text between that has no "..." (so the
 * OK of a later step, «Unloading Steam API...OK», doesn't count).
 */
export const STEAM_SIGNED_IN = "Waiting for user info\\.\\.\\.([^.]|\\.[^.]|\\.\\.[^.])*\\.{0,2}OK";

/**
 * Signs steamcmd in: with the stored session, else with the account's name and password (and
 * the Steam Guard code when there is one). On success it leaves the session, encrypted, in
 * $RUNNER_TEMP/session.enc. On failure it says why in an annotation the console reads.
 */
export function signInScript(): string[] {
  const f = STEAM_FAILURES;
  return [
    "set -uo pipefail",
    'a="$STEAMCMD_DIR/config" && b="$HOME/Steam/config" && mkdir -p "$a" "$b"',
    'log="$RUNNER_TEMP/login.log"',
    "login() {",
    // No prompts: a missing code or password ends the login instead of waiting for a keyboard.
    '  timeout 300 steamcmd +@ShutdownOnFailedCommand 1 +@NoPromptForPassword 1 +login "$@" +quit </dev/null >"$log" 2>&1',
    '  tail -n 15 "$log"',
    // steamcmd ends without a newline and in the middle of a colour code: without a clean line
    // the ::error below is glued to it and GitHub doesn't make it an annotation.
    "  printf '\\033[0m\\n'",
    // Signed in once steamcmd has the user's info. Newer steamcmd prints other waits between
    // "Waiting for user info..." and its OK («...Waiting for compat in post-logon took: 0.1sOK»),
    // sometimes with the OK on the next line, so the log is read as one line. A FAILED or ERROR
    // between the two is not a sign-in.
    // (No grep -q at the end of a pipe: under pipefail its early exit can fail the pipe.)
    `  m=$(tr -d '\\n' < "$log" | grep -aoE "${STEAM_SIGNED_IN}") && [[ "$m" != *FAIL* && "$m" != *ERROR* ]]`,
    "}",
    "ok=",
    'if [ -n "${STEAM_SESSION:-}" ] && [ -n "${STEAM_SESSION_KEY:-}" ]; then',
    '  mkdir -p "$RUNNER_TEMP/in"',
    '  if printf "%s" "$STEAM_SESSION" | openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -a -A -pass env:STEAM_SESSION_KEY | tar -xz -C "$RUNNER_TEMP/in"; then',
    '    for d in a b; do [ -f "$RUNNER_TEMP/in/$d/config.vdf" ] && cp "$RUNNER_TEMP/in/$d/config.vdf" "$a/" && cp "$RUNNER_TEMP/in/$d/config.vdf" "$b/"; done',
    '    login "$STEAM_USERNAME" && ok=session',
    "  fi",
    "fi",
    'if [ -z "$ok" ] && [ -n "${STEAM_PASSWORD:-}" ]; then',
    '  if [ -n "${STEAM_GUARD_CODE:-}" ]; then login "$STEAM_USERNAME" "$STEAM_PASSWORD" "$STEAM_GUARD_CODE" && ok=password',
    '  else login "$STEAM_USERNAME" "$STEAM_PASSWORD" && ok=password; fi',
    "fi",
    'if [ -z "$ok" ]; then',
    '  if grep -qiE "Rate ?Limit" "$log"; then',
    `    echo "::error title=${f.rateLimit}::Steam has had too many sign-ins from GitHub for now. Try again in an hour."`,
    '  elif grep -qiE "Invalid ?Password" "$log"; then',
    `    echo "::error title=${f.password}::Steam refused the account name or the password."`,
    '  elif [ -z "${STEAM_PASSWORD:-}" ]; then',
    `    echo "::error title=${f.signIn}::Steam asks to sign in again with the account's password."`,
    '  elif [ -n "${STEAM_GUARD_CODE:-}" ] && grep -qiE "Invalid ?Login ?Auth ?Code|code mismatch|Expired" "$log"; then',
    `    echo "::error title=${f.badCode}::Steam refused the code. Use the newest email from Steam."`,
    "  else",
    `    echo "::error title=${f.code}::Steam emailed a Steam Guard code to the account's address."`,
    "  fi",
    "  exit 1",
    "fi",
    // The session for next time: both copies of config.vdf, encrypted with the repo's key.
    'mkdir -p "$RUNNER_TEMP/out/a" "$RUNNER_TEMP/out/b"',
    '[ -f "$a/config.vdf" ] && cp "$a/config.vdf" "$RUNNER_TEMP/out/a/"',
    '[ -f "$b/config.vdf" ] && cp "$b/config.vdf" "$RUNNER_TEMP/out/b/"',
    'tar -C "$RUNNER_TEMP/out" -cz a b | openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -a -A -pass env:STEAM_SESSION_KEY > "$RUNNER_TEMP/session.enc"',
    'echo "Signed in to Steam ($ok)"',
  ];
}

/**
 * Uploads windows/ and mac/ to their depots and sets the build live on the branch. If Steam
 * won't commit a build that goes live on the branch (the branch doesn't exist on Steamworks
 * yet, or the account can't set builds live), it uploads it again without going live, so the
 * build is on Steamworks anyway, and says so with a steam-not-live warning.
 */
export function uploadScript(cfg: SteamBuildConfig): string[] {
  const f = STEAM_FAILURES;
  const vdf = (setLive: boolean) => [
    "{",
    `  "AppID" "${cfg.appId}"`,
    '  "Desc" "$desc"',
    '  "ContentRoot" "$root"',
    '  "BuildOutput" "$RUNNER_TEMP/steam-output"',
    ...(setLive ? ['  "SetLive" "$INPUT_BRANCH"'] : []),
    '  "Depots"',
    "  {",
    `    "${cfg.windowsDepot}" { "FileMapping" { "LocalPath" "windows/*" "DepotPath" "." "recursive" "1" } }`,
    `    "${cfg.macDepot}" { "FileMapping" { "LocalPath" "mac/*" "DepotPath" "." "recursive" "1" } }`,
    "  }",
    "}",
  ];
  return [
    "set -uo pipefail",
    'root="$RUNNER_TEMP/build" && mkdir -p "$root" "$RUNNER_TEMP/steam-output"',
    'tar -xzf "$RUNNER_TEMP/steam-build/steam-build.tgz" -C "$root"',
    'desc="${INPUT_DESCRIPTION:-}"',
    `[ -n "$desc" ] || desc=${JSON.stringify(cfg.title + " from the console")}" (\${GITHUB_SHA::7})"`,
    'desc="${desc//\\"/}"',
    'desc="$(printf "%s" "$desc" | tr "\\r\\n" "  ")"',
    'cat > "$RUNNER_TEMP/app_build.vdf" <<VDF',
    '"AppBuild"',
    ...vdf(true),
    "VDF",
    'cat > "$RUNNER_TEMP/app_build_nolive.vdf" <<VDF',
    '"AppBuild"',
    ...vdf(false),
    "VDF",
    // steamcmd's exit code is checked from its log: with bash -e a failing pipeline would end
    // the step before it says why.
    "upload() {",
    '  timeout 3000 steamcmd +@ShutdownOnFailedCommand 1 +@NoPromptForPassword 1 +login "$STEAM_USERNAME" +run_app_build "$1" +quit </dev/null 2>&1 | tee "$2" || true',
    "  printf '\\033[0m\\n'",
    "}",
    'took() { grep -q "Successfully finished AppID" "$1" && ! grep -qE "^ERROR|ERROR!" "$1"; }',
    'why() { grep -E "ERROR|Failed|FAILED" "$1" | tail -n 3 | sed "s/\\x1b\\[[0-9;]*m//g" | tr "\\n" " "; }',
    'log="$RUNNER_TEMP/upload.log"',
    'upload "$RUNNER_TEMP/app_build.vdf" "$log"',
    "live=1",
    'if ! took "$log" && grep -q "Failed to commit build" "$log"; then',
    '  echo "Steam would not commit the build on the ${INPUT_BRANCH} branch: uploading it again without setting it live."',
    "  live=0",
    '  log="$RUNNER_TEMP/upload-nolive.log"',
    '  upload "$RUNNER_TEMP/app_build_nolive.vdf" "$log"',
    "fi",
    'build=$(grep -oE "BuildID [0-9]+" "$log" | tail -n 1 | grep -oE "[0-9]+" || true)',
    'if ! took "$log"; then',
    `  echo "::error title=${f.upload}::Steam did not take the build. $(why "$log")"`,
    "  exit 1",
    "fi",
    'if [ "$live" = 0 ]; then',
    `  echo "::warning title=${f.notLive}::BuildID \${build} is on Steamworks, but Steam did not set it live on the \${INPUT_BRANCH} branch."`,
    '  echo "::notice title=steam-build::BuildID ${build} is on Steamworks, not live on a branch."',
    "else",
    '  echo "::notice title=steam-build::BuildID ${build} is live on the ${INPUT_BRANCH} branch."',
    "fi",
  ];
}

function indent(lines: string[], spaces: number) {
  const pad = " ".repeat(spaces);
  return lines.map((l) => (l ? pad + l : l));
}

/**
 * The whole workflow. checkScript is RPGMAKER_CHECK_SCRIPT (github.functions.ts): the game's
 * data and scripts must load before anything goes to Steam.
 */
export function buildSteamUploadWorkflowYaml(cfg: SteamBuildConfig, checkScript: string[]): string {
  return [
    "# Written by bgp-admin (Store → Steam → Upload to Steam). Changes here are overwritten.",
    "name: Steam Upload",
    "run-name: ${{ inputs.mode == 'login' && 'Sign in to Steam' || format('Upload to Steam ({0})', inputs.branch) }}",
    "",
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      mode:",
    "        description: upload builds and uploads the game; login only signs in to Steam",
    "        type: choice",
    "        options: [upload, login]",
    "        default: upload",
    "      branch:",
    "        description: Steam branch the build goes live on (never the default one)",
    "        type: string",
    `        default: ${STEAM_UPLOAD_BRANCH}`,
    "      description:",
    "        description: Build description shown on Steamworks",
    "        type: string",
    '        default: ""',
    "",
    "permissions:",
    "  contents: read",
    "",
    "concurrency:",
    "  group: steam-upload",
    "  cancel-in-progress: false",
    "",
    "jobs:",
    "  package:",
    "    if: inputs.mode == 'upload'",
    "    runs-on: macos-latest",
    "    timeout-minutes: 30",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: oven-sh/setup-bun@v2",
    "        with:",
    "          bun-version: latest",
    "      - name: Build the game for Windows and Mac",
    "        run: |",
    "          cat > \"$RUNNER_TEMP/check-game.cjs\" <<'CHECK'",
    ...indent(checkScript, 10),
    "          CHECK",
    ...indent(packageScript(cfg), 10),
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          name: steam-build",
    "          path: ${{ runner.temp }}/steam-build.tgz",
    "          retention-days: 1",
    "          compression-level: 0",
    "",
    "  steam:",
    "    needs: package",
    "    if: always() && (needs.package.result == 'success' || (inputs.mode == 'login' && needs.package.result == 'skipped'))",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 60",
    "    env:",
    `      STEAM_USERNAME: \${{ secrets.${STEAM_SECRETS.username} }}`,
    `      STEAM_PASSWORD: \${{ secrets.${STEAM_SECRETS.password} }}`,
    `      STEAM_GUARD_CODE: \${{ secrets.${STEAM_SECRETS.code} }}`,
    `      STEAM_SESSION: \${{ secrets.${STEAM_SECRETS.session} }}`,
    `      STEAM_SESSION_KEY: \${{ secrets.${STEAM_SECRETS.sessionKey} }}`,
    "    steps:",
    "      - uses: CyberAndrii/setup-steamcmd@v1",
    "        id: steamcmd",
    "      - name: Sign in to Steam",
    "        env:",
    "          STEAMCMD_DIR: ${{ steps.steamcmd.outputs.directory }}",
    "        run: |",
    ...indent(signInScript(), 10),
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    `          name: ${STEAM_SESSION_ARTIFACT}`,
    "          path: ${{ runner.temp }}/session.enc",
    "          retention-days: 1",
    "          compression-level: 0",
    "      - if: inputs.mode == 'upload'",
    "        uses: actions/download-artifact@v4",
    "        with:",
    "          name: steam-build",
    "          path: ${{ runner.temp }}/steam-build",
    "      - name: Upload to Steam",
    "        if: inputs.mode == 'upload'",
    "        env:",
    "          INPUT_BRANCH: ${{ inputs.branch }}",
    "          INPUT_DESCRIPTION: ${{ inputs.description }}",
    "        run: |",
    '          case "$INPUT_BRANCH" in ""|default|public) echo "::error title=' +
      STEAM_FAILURES.upload +
      '::The default branch is set live on Steamworks, not from here."; exit 1;; esac',
    ...indent(uploadScript(cfg), 10),
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------
// Reading the runs back.

export type SteamRun = {
  id: number;
  /** run-name: "Sign in to Steam" or "Upload to Steam (beta)". */
  title: string;
  status: string;
  conclusion: string | null;
  createdAt: string;
  url: string;
};

export type SteamUploadState =
  /** No account yet: Joan has to connect one. */
  | { kind: "not-connected" }
  /** A run is on its way. */
  | { kind: "running"; run: SteamRun; login: boolean }
  /** Steam emailed a code; type it. */
  | { kind: "needs-code"; run: SteamRun; badCode: boolean }
  /** The password is wrong, or Steam wants it again: connect the account again. */
  | { kind: "needs-password"; run: SteamRun | null; reason: string }
  /** Signed in and ready to upload. `last` is the last upload, if any. */
  | {
      kind: "ready";
      last: SteamRun | null;
      lastBuildId: string | null;
      lastError: string | null;
      rateLimited: boolean;
      /** The last upload is on Steamworks, but Steam wouldn't set it live on the branch. */
      notLive: boolean;
    };

export const isLoginRun = (run: Pick<SteamRun, "title">) => /^sign in/i.test(run.title);

/**
 * What the Steam upload panel shows, from the repo's Steam secrets, its latest steam-upload
 * runs (newest first) and, for the newest finished one, the titles and messages of its error
 * and notice annotations.
 */
export function steamUploadState(input: {
  secrets: Set<string>;
  runs: SteamRun[];
  annotations: { title: string; message: string; level: string }[];
}): SteamUploadState {
  const { secrets, runs, annotations } = input;
  const hasSession = secrets.has(STEAM_SECRETS.session) && secrets.has(STEAM_SECRETS.sessionKey);
  const hasPassword = secrets.has(STEAM_SECRETS.password);
  if (!secrets.has(STEAM_SECRETS.username) || (!hasSession && !hasPassword)) {
    return { kind: "not-connected" };
  }

  const latest = runs[0] ?? null;
  if (latest && latest.status !== "completed") {
    return { kind: "running", run: latest, login: isLoginRun(latest) };
  }

  const failures =
    latest?.conclusion === "failure" ? annotations.filter((a) => a.level === "failure") : [];
  const failure = failures.find((a) => a.title.startsWith("steam-")) ?? failures[0];
  const title = failure?.title as SteamFailure | undefined;
  if (latest && title === STEAM_FAILURES.code)
    return { kind: "needs-code", run: latest, badCode: false };
  if (latest && title === STEAM_FAILURES.badCode)
    return { kind: "needs-code", run: latest, badCode: true };
  if (latest && (title === STEAM_FAILURES.password || title === STEAM_FAILURES.signIn)) {
    return { kind: "needs-password", run: latest, reason: failure!.message };
  }
  if (!hasSession) {
    // Connected but never signed in, or the session wasn't kept: uploading needs a session, so
    // never offer it. A sign-in that failed without saying why asks for the account again.
    const loginRun = latest && isLoginRun(latest) ? latest : null;
    const failedLogin = loginRun?.conclusion != null && loginRun.conclusion !== "success";
    return {
      kind: "needs-password",
      run: loginRun,
      reason: failedLogin
        ? "Steam didn't let the console sign in. Type the account's name and password again."
        : "",
    };
  }

  const lastUpload = runs.find((r) => !isLoginRun(r)) ?? null;
  const isLatestUpload = lastUpload != null && lastUpload.id === latest?.id;
  const notice = isLatestUpload ? annotations.find((a) => a.title === "steam-build") : undefined;
  const lastBuildId = notice?.message.match(/BuildID (\d+)/)?.[1] ?? null;
  let lastError: string | null = null;
  if (isLatestUpload && latest!.conclusion !== "success") {
    lastError =
      failure?.message ??
      (latest!.conclusion === "cancelled" ? "The upload was cancelled." : "The upload failed.");
  }
  return {
    kind: "ready",
    last: lastUpload,
    lastBuildId,
    lastError,
    rateLimited: title === STEAM_FAILURES.rateLimit,
    notLive: isLatestUpload && annotations.some((a) => a.title === STEAM_FAILURES.notLive),
  };
}

/**
 * The Steam failures a job's log printed, for when GitHub made no annotation of them (an
 * ::error glued to steamcmd's last colour code isn't one). Only lines that start with the
 * command count: the script's own `echo "::error …"` lines are in the log too.
 */
export function steamFailuresFromLog(
  log: string,
): { title: string; message: string; level: string }[] {
  const out: { title: string; message: string; level: string }[] = [];
  // eslint-disable-next-line no-control-regex -- colour codes are what's being skipped
  const re = /^(?:\S+Z )?(?:\x1b\[[0-9;]*m)*::error title=(steam-[a-z-]+)::(.*)$/gm;
  for (const m of log.matchAll(re)) {
    out.push({ title: m[1], message: m[2].replace(/\r$/, "").trim(), level: "failure" });
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// The session artifact: a zip holding session.enc (base64 text). GitHub serves artifacts as
// zips; the Worker has no zip library, and one file is easy to read from the central directory.

export async function readOnlyZipEntry(
  zip: Uint8Array,
): Promise<{ name: string; data: Uint8Array }> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a zip file");
  const cd = view.getUint32(eocd + 16, true);
  if (view.getUint32(cd, true) !== 0x02014b50) throw new Error("Broken zip directory");
  const method = view.getUint16(cd + 10, true);
  const compressedSize = view.getUint32(cd + 20, true);
  const nameLength = view.getUint16(cd + 28, true);
  const localOffset = view.getUint32(cd + 42, true);
  const name = new TextDecoder().decode(zip.subarray(cd + 46, cd + 46 + nameLength));
  if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error("Broken zip entry");
  const start =
    localOffset +
    30 +
    view.getUint16(localOffset + 26, true) +
    view.getUint16(localOffset + 28, true);
  const raw = zip.subarray(start, start + compressedSize);
  if (method === 0) return { name, data: raw };
  if (method !== 8) throw new Error(`Unsupported zip compression ${method}`);
  if (typeof DecompressionStream === "undefined") {
    // Bun (the tests) has no DecompressionStream; the Worker does.
    const { inflateRawSync } = await import("node:zlib");
    return { name, data: new Uint8Array(inflateRawSync(raw)) };
  }
  const stream = new Blob([new Uint8Array(raw)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  return { name, data: new Uint8Array(await new Response(stream).arrayBuffer()) };
}

/** A fresh key for the session's encryption: 32 random bytes, hex. */
export function newSessionKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A Steam Guard email code: five letters or digits. */
export function normalizeSteamCode(code: string): string | null {
  const c = code.trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9]{5}$/.test(c) ? c : null;
}
