import { githubHeaders } from "@/lib/github.functions";
import { telegramChatId } from "@/lib/telegram.server";
import nacl from "tweetnacl";
import { blake2b } from "blakejs";

const GITHUB_API = "https://api.github.com";
const ORG = "Bible-Games-Project";

// Secrets that wire a repo's publish runs to the Telegram chat. Missing
// environment values simply mean the secret is skipped, never a hard failure:
// creating an app must not depend on notifications being configured. A chat
// stored in app_settings wins over the TELEGRAM_CHAT_ID secret.
export const telegramSecrets = async (): Promise<{ name: string; value: string }[]> => {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = await telegramChatId().catch(() => process.env.TELEGRAM_CHAT_ID || null);
  if (!token || !chat) return [];
  return [
    { name: "TELEGRAM_BOT_TOKEN", value: token },
    { name: "TELEGRAM_CHAT_ID", value: chat },
  ];
};

// Libsodium-compatible crypto_box_seal using tweetnacl (pure JS, no WASM on
// Workers). Format: ephemeral_pk (32) || ciphertext, with the nonce derived as
// the first 24 bytes of BLAKE2b(ephemeral_pk || recipient_pk).
export const encryptSecret = (publicKeyB64: string, value: string): string => {
  const recipientKey = new Uint8Array(
    atob(publicKeyB64).split("").map((c) => c.charCodeAt(0)),
  );
  const messageBytes = new TextEncoder().encode(value);
  const ephemeral = nacl.box.keyPair();

  const combinedKeys = new Uint8Array(64);
  combinedKeys.set(ephemeral.publicKey, 0);
  combinedKeys.set(recipientKey, 32);
  const nonce = blake2b(combinedKeys, undefined, nacl.box.nonceLength);

  const ciphertext = nacl.box(messageBytes, nonce, recipientKey, ephemeral.secretKey);

  const combined = new Uint8Array(32 + ciphertext.length);
  combined.set(ephemeral.publicKey, 0);
  combined.set(ciphertext, 32);
  return btoa(String.fromCharCode(...combined));
};

// Push the given secrets to the repo. Returns the names that could not be set,
// in the caller's own language, so each flow decides how visible the failure is.
export const setRepoSecrets = async (
  repoName: string,
  secrets: { name: string; value: string }[],
  owner: string = ORG,
): Promise<string[]> => {
  if (!secrets.length) return [];

  const pkRes = await fetch(`${GITHUB_API}/repos/${owner}/${repoName}/actions/secrets/public-key`, {
    headers: githubHeaders(),
  });
  if (!pkRes.ok) return secrets.map((s) => s.name);
  const pkBody = await pkRes.json();

  const failed: string[] = [];
  for (const s of secrets) {
    const res = await fetch(`${GITHUB_API}/repos/${owner}/${repoName}/actions/secrets/${s.name}`, {
      method: "PUT",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        encrypted_value: encryptSecret(pkBody.key, s.value),
        key_id: pkBody.key_id,
      }),
    });
    if (!res.ok) failed.push(s.name);
  }
  return failed;
};

// Convenience wrapper: only the Telegram device, used by createApp (linked
// repos) and createAppWithRepo (new repos) so both paths notify the same chat.
export const setPublishTelegramSecrets = async (repoName: string): Promise<string[]> =>
  setRepoSecrets(repoName, await telegramSecrets());

// Sets the Telegram secrets on a repo that lacks either of them, and leaves a repo
// that has both alone (its chat may be a different one on purpose). Games linked
// to the console by hand (Gospi Kids was inserted by SQL) never got them, and
// their deploys failed on the notify job; triggerDeploy calls this first so the
// next deploy notifies. Returns the names that could not be set.
export const ensurePublishTelegramSecrets = async (repoName: string): Promise<string[]> => {
  const res = await fetch(`${GITHUB_API}/repos/${ORG}/${repoName}/actions/secrets?per_page=100`, {
    headers: githubHeaders(),
  });
  if (!res.ok) return ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"];
  const body = (await res.json()) as { secrets?: { name: string }[] };
  const present = new Set((body.secrets ?? []).map((s) => s.name));
  if (present.has("TELEGRAM_BOT_TOKEN") && present.has("TELEGRAM_CHAT_ID")) return [];
  return setRepoSecrets(repoName, await telegramSecrets());
};

// The Cloudflare secrets the preview workflow deploys with. Repos made by "create repo"
// get them then; a game linked another way (the RPG Maker project of Didactic Jesus Game,
// in Joan's own GitHub account rather than the organization) gets them when its preview
// is turned on. A repo that has both is left alone. Returns the names that could not be set.
export const ensurePreviewCloudflareSecrets = async (
  owner: string,
  repoName: string,
): Promise<string[]> => {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const names = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];
  if (!token || !account) return names;
  const res = await fetch(`${GITHUB_API}/repos/${owner}/${repoName}/actions/secrets?per_page=100`, {
    headers: githubHeaders(),
  });
  if (!res.ok) return names;
  const body = (await res.json()) as { secrets?: { name: string }[] };
  const present = new Set((body.secrets ?? []).map((s) => s.name));
  if (names.every((n) => present.has(n))) return [];
  return setRepoSecrets(
    repoName,
    [
      { name: "CLOUDFLARE_API_TOKEN", value: token },
      { name: "CLOUDFLARE_ACCOUNT_ID", value: account },
    ],
    owner,
  );
};
