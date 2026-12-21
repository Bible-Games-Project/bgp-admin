// Weekly reels on the Videos page. Each game can have a weekly brief: one night a week (the
// team picks which) the console checks how far ahead the game's reels go, and asks for the
// ones missing to keep them ready for the days ahead the team set (one a day, after the last
// one already scheduled), in the format the team set. A web game's brief goes to its
// Build chat, which has the game's repo and its tools, so it records the game and makes the
// videos (voice, music, text) and saves them in the repo; a game with no repo gets it in its
// Videos conversation, which only writes the plan. Either way Claude answers with a ```reels
// block that the console keeps as the reels (video_reels), with a link to each video when
// there is one. The team reviews them on the page. A web game can also have them scheduled
// (auto_schedule): the Build chat then schedules each one for its day with the repo's own
// publishing tool, without asking. Otherwise nothing is posted or scheduled anywhere.
//
// Pure rules here; the server side is video-reels.server.ts and video-brief.server.ts.

/** Days between two reels: one a day. */
export const REEL_EVERY_DAYS = 1;
export const MAX_FORMAT_CHARS = 4000;
/** How far ahead the reels are kept ready, in days: the team picks it, within these. */
export const MIN_DAYS_AHEAD = 7;
export const MAX_DAYS_AHEAD = 28;
export const DEFAULT_DAYS_AHEAD = 7;
/** The night the console checks, as Date.getUTCDay() (0 is Sunday). */
export const DEFAULT_CHECK_WEEKDAY = 0;
export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
/**
 * When the brief goes, as the page says it. The Cron Trigger in vite.config.ts runs every night
 * at 20:00 and 22:00 UTC (21:00 and 23:00 in Madrid in winter): change both together.
 */
export const briefLabel = (weekday: number) =>
  `every ${WEEKDAYS[weekday] ?? WEEKDAYS[DEFAULT_CHECK_WEEKDAY]} night`;
/** Reels one brief can hand over: one a day for the longest horizon, and a spare. */
export const MAX_REELS = Math.ceil(MAX_DAYS_AHEAD / REEL_EVERY_DAYS) + 1;
/** The context of a Build chat message that is the weekly brief, so its reels are kept. */
export const REELS_BRIEF_PURPOSE = "reels";

/** A game's reel schedule, from video_settings, with the defaults for what isn't set. */
export function reelSchedule(
  settings:
    | { days_ahead?: unknown; check_weekday?: unknown; auto_schedule?: unknown }
    | null
    | undefined,
) {
  const days = Number(settings?.days_ahead);
  const weekday = Number(settings?.check_weekday);
  return {
    daysAhead:
      Number.isInteger(days) && days >= MIN_DAYS_AHEAD && days <= MAX_DAYS_AHEAD
        ? days
        : DEFAULT_DAYS_AHEAD,
    checkWeekday:
      Number.isInteger(weekday) && weekday >= 0 && weekday <= 6 ? weekday : DEFAULT_CHECK_WEEKDAY,
    /** Whether the Build chat schedules the reels it makes (web games only). */
    autoSchedule: settings?.auto_schedule === true,
  };
}

/** Whether a Build chat message's context marks it as the weekly reels brief. */
export function isReelsBrief(context: unknown) {
  return Boolean(
    context &&
    typeof context === "object" &&
    (context as { purpose?: unknown }).purpose === REELS_BRIEF_PURPOSE,
  );
}

export type PlannedReel = {
  publishOn: string;
  title: string;
  hook: string;
  script: string;
  voiceover: string;
  caption: string;
  hashtags: string[];
  /** Where the finished video is: a web address, or a path on the game's preview. */
  video: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const ymd = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (day: string, days: number) =>
  ymd(new Date(new Date(`${day}T00:00:00Z`).getTime() + days * DAY_MS));

/** The Monday (UTC) of the week a day belongs to, as YYYY-MM-DD. */
export function mondayOf(day: string | Date) {
  const date = typeof day === "string" ? new Date(`${day}T00:00:00Z`) : day;
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const back = (new Date(midnight).getUTCDay() + 6) % 7;
  return ymd(new Date(midnight - back * DAY_MS));
}

/** The last day the reels should reach: `daysAhead` days after today (UTC). */
export const horizonEnd = (now: Date, daysAhead: number) => addDays(ymd(now), daysAhead);

/**
 * The days a brief sent now asks reels for: one a day, starting the day after the last reel
 * already scheduled (or tomorrow, when there's none from today on), up to
 * `daysAhead` days from today. The team sets the pace: a gap before their last reel is
 * theirs, so it's left as it is. Empty when the reels already reach that far.
 */
export function daysToMake(now: Date, daysAhead: number, scheduled: string[] = []) {
  const today = ymd(now);
  const end = horizonEnd(now, daysAhead);
  const last = scheduled
    .filter((day) => day >= today)
    .sort()
    .at(-1);
  let day = last ? addDays(last, REEL_EVERY_DAYS) : addDays(today, 1);
  if (day <= today) day = addDays(today, 1);
  const days: string[] = [];
  for (; day <= end; day = addDays(day, REEL_EVERY_DAYS)) days.push(day);
  return days;
}

/** The days from tomorrow to the horizon that already have a reel scheduled. */
export const scheduledAhead = (now: Date, daysAhead: number, scheduled: string[]) => {
  const today = ymd(now);
  const end = horizonEnd(now, daysAhead);
  return [...new Set(scheduled)].filter((day) => day > today && day <= end).sort();
};

const WEEKDAY = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
export const dayLabel = (day: string) => WEEKDAY.format(new Date(`${day}T00:00:00Z`));

/** The message the weekly brief sends to a game's Videos conversation, for the given days. */
export function weeklyBriefPrompt(days: string[], format: string) {
  return [
    `Weekly brief: plan this game's reels, one for each of these days: ${days.map(dayLabel).join(", ")}.`,
    "",
    format.trim()
      ? `Our reel format:\n${format.trim()}`
      : "We haven't set a reel format here yet: use the one we agreed in this conversation, or a short one of your own (20–30 seconds, a hook in the first two seconds, gameplay, a call to download).",
    "",
    "Make them different from the reels you planned before. Answer with a short line for us and then the plan as a reels block.",
  ].join("\n");
}

/** What the reels block says about the video, for the Build chat brief. */
const VIDEO_FIELD_DOC =
  '- "video": where the finished video is: its address on the game\'s preview (for example https://bgp-<repo>.pages.dev/shorts/<id>.mp4), or its path under public/ (shorts/<id>.mp4). Leave it empty if that reel has no video yet.';

/** The brief's rule when the team reviews the videos before anything goes out. */
const DONT_SCHEDULE_LINE =
  "- Don't post or schedule anything on any network or service (no Upload-Post, Metricool, Postiz, YouTube…), even if this repo has a script for it. We review the videos on the Videos page first.";

/** The brief's rules when the team wants the reels scheduled on their own (auto_schedule). */
const SCHEDULE_LINES = [
  "- Schedule each finished reel for its day yourself, without asking us: the way this repo already schedules its posts (AGENTS.md and tools/ say how, for example tools/shorts/publish.mjs on Upload-Post), at the time of day its last scheduled posts go out, and record it in the repo's log as usual. We turned this on in the console, so it's what we want: it replaces any earlier rule of this brief that said not to schedule.",
  "- Schedule them, never post them right away, and never on a day that already has a reel. Don't move or cancel anything already scheduled.",
  "- If this repo has no way to schedule posts yet, don't set one up or sign up anywhere: make the videos and tell us in your short line that they aren't scheduled.",
];

/**
 * The weekly brief for a web game's Build chat: make the reels for `days` with the repo's own
 * tools, keep them in the repo, and hand them over in a reels block. With `schedule` Claude
 * also schedules each one for its day, the way the repo already schedules its posts, without
 * asking; without it nothing is posted or scheduled. `alreadyScheduled` are the days ahead
 * that already have a reel, for Claude to leave alone, and Claude checks for more.
 */
export function buildBriefPrompt(
  days: string[],
  format: string,
  previewUrl: string | null,
  alreadyScheduled: string[] = [],
  schedule = false,
) {
  return [
    `Weekly reels brief (sent by the console's Videos page): make this game's reels, one for each of these days: ${days.map(dayLabel).join(", ")}.`,
    alreadyScheduled.length
      ? `These days already have a reel scheduled: ${alreadyScheduled.map(dayLabel).join(", ")}. Leave them as they are.`
      : "",
    "",
    "The team sets the pace of the posts and may have scheduled reels themselves. Before you make anything, check what this game already has scheduled (its log in tools/shorts/published.json, scripts/reels/schedule.json or video/schedule.json, or the Upload-Post schedule): don't make a reel for a day that already has one, and don't move or cancel anything that is scheduled.",
    "",
    format.trim()
      ? `Our reel format:\n${format.trim()}`
      : "We haven't set a reel format on the Videos page: use the one this repo already follows for its shorts, or a short one of your own (vertical, 20–30 seconds, a hook in the first two seconds, gameplay, a call to download).",
    "",
    "How:",
    "- Make finished videos, not only scripts: record the game, add the text on screen, the voice-over and the music. If this repo already has a way to make shorts (look in AGENTS.md and tools/), use it. If it hasn't, set one up in tools/shorts/ and explain it in AGENTS.md, so the next brief can reuse it.",
    "- Save each video under public/shorts/ so the preview serves it, and commit and push as usual.",
    ...(schedule ? SCHEDULE_LINES : [DONT_SCHEDULE_LINE]),
    "- Make them different from the reels you made before.",
    "- If they're too many to finish in this message, finish the earliest days first and hand over those: the console asks for the rest later.",
    previewUrl ? `- The game's preview is ${previewUrl}.` : "",
    "",
    "End your answer with a short line for us and then the reels as one fenced block with the language `reels`: a JSON array with one object per reel, with these fields, all strings except hashtags:",
    '- "day": the day it comes out, YYYY-MM-DD',
    '- "title": a short name for it',
    '- "hook": the first two seconds (what is on screen and said)',
    '- "script": what is on screen, shot by shot',
    '- "voiceover": the words of the voice-over',
    '- "caption": the post text',
    '- "hashtags": an array of hashtags, each starting with #',
    VIDEO_FIELD_DOC,
    "The console keeps that block and shows the reels and their videos on the Videos page, so keep it valid JSON.",
  ]
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n");
}

/**
 * A reel's video as a web address: kept as it is if it's one (https only), or put on the
 * game's preview if it's a path (with or without public/). Empty if there's no way to show it.
 */
export function videoUrl(video: string, previewUrl: string | null) {
  const value = video.trim();
  if (!value) return null;
  if (/^https:\/\//i.test(value)) {
    try {
      return new URL(value).toString();
    } catch {
      return null;
    }
  }
  if (/^[a-z]+:/i.test(value) || !previewUrl) return null;
  const path = value.replace(/^\.?\/+/, "").replace(/^public\//, "");
  if (!path || path.split("/").includes("..")) return null;
  return `${previewUrl.replace(/\/+$/, "")}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** How Claude hands over a plan, for the Videos system prompt. */
export const REELS_BLOCK_DOCS = [
  "When you plan reels for given days (the weekly brief, or when asked to plan a week), put the plan in one fenced block with the language `reels`: a JSON array with one object per reel, with these fields, all strings except hashtags:",
  '- "day": the day it comes out, YYYY-MM-DD',
  '- "title": a short name for it',
  '- "hook": the first two seconds (what is on screen and said)',
  '- "script": what is on screen, shot by shot, with the text on screen and the length of each shot',
  '- "voiceover": the words of the voice-over, exactly as they will be read, in the language of the reel',
  '- "caption": the post text',
  '- "hashtags": an array of hashtags, each starting with #',
  "The console keeps that block as the week's plan and shows it on the Videos page, so keep it valid JSON. Outside it, write only a short line for the person.",
].join("\n");

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/**
 * The reels in a reply's ```reels block, or null if it has none (or it isn't valid).
 * A reel without a valid day (YYYY-MM-DD) or a title is dropped; at most MAX_REELS of them.
 */
export function parseReelPlan(reply: string | null | undefined): PlannedReel[] | null {
  if (!reply) return null;
  const match = /```reels[^\n]*\n([\s\S]*?)```/.exec(reply);
  if (!match) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(match[1]);
  } catch {
    return null;
  }
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { reels?: unknown }).reels)
      ? (raw as { reels: unknown[] }).reels
      : null;
  if (!list) return null;
  const reels: PlannedReel[] = [];
  for (const item of list.slice(0, MAX_REELS * 2)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const day = text(r.day ?? r.date, 10);
    const title = text(r.title, 200);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) continue;
    if (!title) continue;
    const hashtags = (
      Array.isArray(r.hashtags) ? r.hashtags : String(r.hashtags ?? "").split(/\s+/)
    )
      .map((h) => text(h, 60).replace(/^#?/, "#"))
      .filter((h) => h.length > 1)
      .slice(0, 30);
    reels.push({
      publishOn: day,
      title,
      hook: text(r.hook, 1000),
      script: text(r.script, 6000),
      voiceover: text(r.voiceover, 3000),
      caption: text(r.caption, 2200),
      hashtags,
      video: text(r.video ?? r.url, 500),
    });
    if (reels.length >= MAX_REELS) break;
  }
  return reels.length ? reels : null;
}

/** Whether tonight is a game's brief night: weekly reels on, and the night the team picked. */
export function isBriefNight(
  settings: { weekly_reels: boolean; check_weekday?: unknown } | null,
  now: Date,
) {
  return Boolean(settings?.weekly_reels) && now.getUTCDay() === reelSchedule(settings).checkWeekday;
}
