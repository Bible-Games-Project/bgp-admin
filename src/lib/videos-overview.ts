// Every brand's reels in one place, for the Videos page's "All" view and its conversation with
// Claude. A brand is an Upload-Post profile (one per channel: its Instagram, TikTok, YouTube…).
// With the key the team pasted for the metrics (reel-metrics.ts), Upload-Post tells the brands
// and their networks (/users), what is still to come out (/schedule) and what already went out,
// network by network, with what failed (/history). That covers brands with no game in the
// console, and posts scheduled or changed on Upload-Post's own website.
//
// Upload-Post doesn't know the console's games. A brand's games are the ones whose reels the
// console already keeps metrics for, matched by job id; two games may share one brand.
//
// Nothing here changes a post: a game keeps its own log of what it scheduled, and the weekly
// brief trusts it, so changes go through the game's Build chat.
//
// Pure rules here; the server side is videos-overview.server.ts.

import { cleanJob } from "@/lib/reel-metrics";

/** Pending posts shown at most, all brands together, the soonest first. */
export const MAX_PENDING = 500;
/** Upload-Post's biggest history page: one line per network of each post. */
export const HISTORY_LINES = 100;

export type GameRef = { id: string; name: string };

export type Brand = {
  /** The Upload-Post profile. */
  profile: string;
  /** The games whose reels go out from it. Empty: none the console knows of. */
  games: GameRef[];
  /** Its connected networks. */
  networks: string[];
  /** Networks Upload-Post says must be connected again. */
  reconnect: string[];
  /** Posts still to come out, and when the first and the last do. */
  pending: number;
  nextAt: string | null;
  lastAt: string | null;
};

export type BrandPost = {
  key: string;
  profile: string;
  title: string;
  /** ISO. When its networks go at different times, the last one. */
  at: string;
  platforms: string[];
  /** Set when the console knows which game it is from. */
  game: GameRef | null;
};

export type PublishedPost = BrandPost & {
  links: { platform: string; url: string }[];
  failed: { platform: string; error: string }[];
  /** Views on every network together, when the console has read them. */
  views: number | null;
};

export type VideosOverview = {
  connected: boolean;
  rejected: boolean;
  last4: string | null;
  brands: Brand[];
  pending: BrandPost[];
  /** Pending posts in all, which may be more than the ones listed. */
  pendingTotal: number;
  /** The latest posts, newest first. */
  published: PublishedPost[];
  /** What Upload-Post didn't answer, in words for the page. */
  problems: string[];
};

/** What the console already knows about an Upload-Post job, from the reels' metrics. */
export type KnownJob = { job: string; game: GameRef; views: number | null };

type Raw = Record<string, unknown>;
const obj = (value: unknown): Raw =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {};
const list = (value: unknown) => (Array.isArray(value) ? value.map(obj) : []);
const str = (value: unknown, max = 300) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const network = (value: unknown) => str(value, 30).toLowerCase();

/** A date from Upload-Post in ms. It gives UTC, at times without saying so. */
export function utcMs(value: unknown) {
  const text = str(value, 40);
  if (!text) return NaN;
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) || !/\d{2}:\d{2}/.test(text);
  return Date.parse(zoned ? text : `${text.replace(" ", "T")}Z`);
}

const postTitle = (value: unknown) =>
  str(value)
    .replace(/\s*#Shorts\s*$/i, "")
    .trim();

/**
 * One reel goes out as several posts (one per network, some hours apart, or tried again after
 * a failure): those of one brand with one title on one day (UTC, as the weekly brief counts).
 */
const postKey = (profile: string, title: string, ms: number, job: string) =>
  `${profile}|${new Date(ms).toISOString().slice(0, 10)}|${title.toLowerCase() || job}`;

/** The brands, from /users: each profile with the networks it has connected. */
function readBrands(users: unknown) {
  return list(obj(users).profiles)
    .map((p) => {
      const networks: string[] = [];
      const reconnect: string[] = [];
      for (const [name, account] of Object.entries(obj(p.social_accounts))) {
        // Not connected: an empty string or null.
        if (!account) continue;
        networks.push(network(name));
        if (obj(account).reauth_required === true) reconnect.push(network(name));
      }
      return { profile: str(p.username, 100), networks, reconnect };
    })
    .filter((p) => p.profile);
}

/** Everything the "All" view shows, from Upload-Post's three answers (undefined: no answer). */
export function videosOverview({
  users,
  schedule,
  history,
  jobs,
  now,
}: {
  users: unknown;
  schedule: unknown;
  history: unknown;
  jobs: KnownJob[];
  now: Date;
}): Pick<VideosOverview, "brands" | "pending" | "pendingTotal" | "published"> {
  const known = new Map(jobs.map((j) => [j.job, j]));

  const published = new Map<string, PublishedPost & { jobs: Set<string> }>();
  const games = new Map<string, Map<string, GameRef>>();
  for (const line of list(obj(history).history)) {
    const profile = str(line.profile_username, 100);
    const ms = utcMs(line.upload_timestamp);
    const platform = network(line.platform);
    if (!profile || Number.isNaN(ms) || !platform) continue;
    const job = cleanJob(line.job_id);
    const game = known.get(job)?.game ?? null;
    if (game) {
      if (!games.has(profile)) games.set(profile, new Map());
      games.get(profile)!.set(game.id, game);
    }
    const title = postTitle(line.post_title) || postTitle(line.post_caption).split("\n")[0];
    const key = postKey(profile, title, ms, job || str(line.request_id, 100));
    let post = published.get(key);
    if (!post) {
      post = {
        key,
        profile,
        title: title || "(no title)",
        at: new Date(ms).toISOString(),
        platforms: [],
        game: null,
        links: [],
        failed: [],
        views: null,
        jobs: new Set(),
      };
      published.set(key, post);
    }
    if (ms > Date.parse(post.at)) post.at = new Date(ms).toISOString();
    post.game ??= game;
    if (job) post.jobs.add(job);
    if (line.success === false) {
      if (!post.platforms.includes(platform) && !post.failed.some((f) => f.platform === platform))
        post.failed.push({
          platform,
          error: str(line.error_message) || "Upload-Post doesn't say why",
        });
      continue;
    }
    // It went out, even if another try failed.
    post.failed = post.failed.filter((f) => f.platform !== platform);
    if (!post.platforms.includes(platform)) post.platforms.push(platform);
    const url = str(line.post_url, 500);
    if (/^https:\/\//.test(url) && !post.links.some((l) => l.platform === platform))
      post.links.push({ platform, url });
  }

  const pending = new Map<string, BrandPost>();
  for (const line of list(obj(schedule).scheduled_posts)) {
    const profile = str(line.profile_username, 100);
    const ms = utcMs(line.scheduled_date);
    if (!profile || Number.isNaN(ms) || ms <= now.getTime()) continue;
    const job = cleanJob(line.job_id);
    const title = postTitle(line.title) || postTitle(line.caption).split("\n")[0];
    const key = postKey(profile, title, ms, job);
    const platforms = (Array.isArray(line.platforms) ? line.platforms : [])
      .map(network)
      .filter(Boolean);
    const post = pending.get(key);
    if (!post) {
      pending.set(key, {
        key,
        profile,
        title: title || "(no title)",
        at: new Date(ms).toISOString(),
        platforms: [...new Set(platforms)],
        game: known.get(job)?.game ?? null,
      });
      continue;
    }
    if (ms > Date.parse(post.at)) post.at = new Date(ms).toISOString();
    for (const p of platforms) if (!post.platforms.includes(p)) post.platforms.push(p);
  }

  // A brand with one game: its posts are that game's.
  const onlyGame = (profile: string) => {
    const of = [...(games.get(profile)?.values() ?? [])];
    return of.length === 1 ? of[0] : null;
  };
  const upcoming = [...pending.values()]
    .map((p) => ({ ...p, game: p.game ?? onlyGame(p.profile) }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const past = [...published.values()]
    .map(({ jobs: own, ...p }) => {
      const views = [...own]
        .map((job) => known.get(job)?.views ?? null)
        .filter((v): v is number => v !== null);
      return {
        ...p,
        game: p.game ?? onlyGame(p.profile),
        views: views.length ? views.reduce((a, b) => a + b, 0) : null,
      };
    })
    .sort((a, b) => b.at.localeCompare(a.at));

  // The profiles Upload-Post lists, and any other its posts name (if /users didn't answer).
  const profiles = readBrands(users);
  for (const { profile } of [...upcoming, ...past])
    if (!profiles.some((p) => p.profile === profile))
      profiles.push({ profile, networks: [], reconnect: [] });
  const brands = profiles
    .map((p) => {
      const own = upcoming.filter((post) => post.profile === p.profile);
      return {
        ...p,
        games: [...(games.get(p.profile)?.values() ?? [])],
        pending: own.length,
        nextAt: own[0]?.at ?? null,
        lastAt: own.at(-1)?.at ?? null,
      };
    })
    .sort((a, b) => a.profile.localeCompare(b.profile));

  return {
    brands,
    pending: upcoming.slice(0, MAX_PENDING),
    pendingTotal: upcoming.length,
    published: past,
  };
}

/** A profile's name for people: "Brand_1_RPG" is "Brand 1 RPG". */
export const brandName = (profile: string) => profile.replace(/_+/g, " ").trim() || profile;
