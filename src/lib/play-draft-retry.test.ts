import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the script inside deploy-android.yml's retry step against a fake Google Play.
const yaml = readFileSync(
  join(import.meta.dir, "../../.github/workflows/deploy-android.yml"),
  "utf8",
);
const script = yaml
  .split("play-retry.cjs\" <<'EOF'\n")[1]
  .split("\n          EOF\n")[0]
  .replace(/^ {10}/gm, "");

const DRAFT_ERROR = "Only releases with status draft may be created on draft app.";
let dir: string;
let server: ReturnType<typeof Bun.serve>;
/** What the fake Play answers when a release with this status is committed; null accepts it. */
let refuse: (status: string) => string | null;
let committed: string[];
let edits: Map<string, string>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "play-retry-"));
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/token") return Response.json({ access_token: "t" });
      if (path.endsWith("/edits")) {
        const id = `e${edits.size + 1}`;
        edits.set(id, "");
        return Response.json({ id });
      }
      if (path.endsWith("/bundles")) return Response.json({ versionCode: 12 });
      const id = path.match(/edits\/(e\d+)/)![1];
      if (path.includes("/tracks/")) {
        const body = (await req.json()) as { releases: { status: string }[] };
        edits.set(id, body.releases[0].status);
        return Response.json(body);
      }
      const message = refuse(edits.get(id)!);
      if (message) return Response.json({ error: { message } }, { status: 400 });
      committed.push(edits.get(id)!);
      return Response.json({ id });
    },
  });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  writeFileSync(
    join(dir, "sa.json"),
    JSON.stringify({
      client_email: "ci@example.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
      token_uri: `${server.url.origin}/token`,
    }),
  );
  mkdirSync(join(dir, "notes"));
  writeFileSync(join(dir, "notes/whatsnew-en-US"), "Fixes.");
  writeFileSync(join(dir, "app.aab"), "aab");
  writeFileSync(join(dir, "retry.cjs"), script);
});
afterAll(() => {
  server.stop(true);
  rmSync(dir, { recursive: true });
});
beforeEach(() => {
  committed = [];
  edits = new Map();
  writeFileSync(join(dir, "output"), "");
});

async function run() {
  const proc = Bun.spawn(["node", join(dir, "retry.cjs")], {
    stdout: "pipe",
    env: {
      ...process.env,
      PACKAGE_NAME: "com.example.game",
      PLAY_TRACK: "production",
      SERVICE_ACCOUNT_FILE: join(dir, "sa.json"),
      WHATS_NEW_DIR: join(dir, "notes"),
      AAB: join(dir, "app.aab"),
      GITHUB_OUTPUT: join(dir, "output"),
      PLAY_API: server.url.origin,
    },
  });
  const log = await new Response(proc.stdout).text();
  return { code: await proc.exited, log, output: readFileSync(join(dir, "output"), "utf8") };
}

describe("deploy-android.yml's retry of a refused Google Play upload", () => {
  test("saves a draft for a game that was never published", async () => {
    refuse = (status) => (status === "draft" ? null : DRAFT_ERROR);
    const r = await run();
    expect(r.code).toBe(0);
    expect(committed).toEqual(["draft"]);
    expect(r.output).toBe("draft=true\n");
  });

  test("never turns another error into a draft", async () => {
    refuse = () => "The caller does not have permission";
    const r = await run();
    expect(r.code).toBe(1);
    expect(committed).toEqual([]);
    expect(r.log).toContain("::error::The caller does not have permission");
    expect(r.output).toBe("");
  });

  test("publishes as usual when the first failure was a passing one", async () => {
    refuse = () => null;
    const r = await run();
    expect(r.code).toBe(0);
    expect(committed).toEqual(["completed"]);
    expect(r.output).toBe("");
  });
});
