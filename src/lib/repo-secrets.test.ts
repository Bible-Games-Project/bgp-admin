import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

mock.module("@/lib/telegram.server", () => ({ telegramChatId: async () => "-100chat" }));
// github.functions imports the agent docs, which only load under Vite.
mock.module("@/lib/agent-docs.server", () => ({ commitAgentDocs: async () => [] }));

const { ensurePublishTelegramSecrets, ensurePreviewCloudflareSecrets } =
  await import("@/lib/repo-secrets.server");

// A 32-byte public key, as GitHub returns it.
const PUBLIC_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

describe("ensurePublishTelegramSecrets", () => {
  let calls: { url: string; method: string }[] = [];
  const realFetch = globalThis.fetch;
  const env = { ...process.env };

  const stubGithub = (names: string[]) => {
    calls = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET" });
      if (url.includes("/actions/secrets?")) {
        return new Response(JSON.stringify({ secrets: names.map((name) => ({ name })) }));
      }
      if (url.endsWith("/public-key")) {
        return new Response(JSON.stringify({ key: PUBLIC_KEY, key_id: "k1" }));
      }
      return new Response(null, { status: 201 });
    }) as typeof fetch;
  };

  beforeEach(() => {
    process.env.GITHUB_PAT = "pat";
    process.env.TELEGRAM_BOT_TOKEN = "bot";
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    process.env = { ...env };
  });

  it("sets both secrets on a repo linked by hand without them", async () => {
    stubGithub(["ANDROID_KEYSTORE", "KEY_ALIAS"]);
    expect(await ensurePublishTelegramSecrets("bible-games-for-kids")).toEqual([]);
    const puts = calls.filter((c) => c.method === "PUT").map((c) => c.url.split("/").pop());
    expect(puts).toEqual(["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"]);
  });

  it("leaves a repo that already has both alone", async () => {
    stubGithub(["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"]);
    expect(await ensurePublishTelegramSecrets("exodus-serpent-saga")).toEqual([]);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
  });

  it("reports both names when GitHub won't list the secrets", async () => {
    calls = [];
    globalThis.fetch = (async () => new Response("", { status: 403 })) as unknown as typeof fetch;
    expect(await ensurePublishTelegramSecrets("x")).toEqual([
      "TELEGRAM_BOT_TOKEN",
      "TELEGRAM_CHAT_ID",
    ]);
  });

  it("sets the Cloudflare secrets on a repo outside the organization", async () => {
    process.env.CLOUDFLARE_API_TOKEN = "cf";
    process.env.CLOUDFLARE_ACCOUNT_ID = "acct";
    stubGithub([]);
    expect(
      await ensurePreviewCloudflareSecrets("biblegamesproject", "didactic-jesus-game"),
    ).toEqual([]);
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.url.split("/").pop())).toEqual([
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_ACCOUNT_ID",
    ]);
    expect(puts.every((c) => c.url.includes("/repos/biblegamesproject/didactic-jesus-game/"))).toBe(
      true,
    );
  });

  it("leaves Cloudflare secrets that are already there", async () => {
    process.env.CLOUDFLARE_API_TOKEN = "cf";
    process.env.CLOUDFLARE_ACCOUNT_ID = "acct";
    stubGithub(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]);
    expect(await ensurePreviewCloudflareSecrets("biblegamesproject", "x")).toEqual([]);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
  });
});
