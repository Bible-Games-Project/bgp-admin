import { describe, expect, test } from "bun:test";
import {
  MAX_REELS,
  REELS_BLOCK_DOCS,
  REELS_BRIEF_PURPOSE,
  briefLabel,
  buildBriefPrompt,
  daysToMake,
  horizonEnd,
  isBriefNight,
  isReelsBrief,
  videoUrl,
  mondayOf,
  parseReelPlan,
  reelSchedule,
  scheduledAhead,
  weeklyBriefPrompt,
} from "./video-reels";
import { videoSystemPrompt } from "./videos";

const reel = (day: string, extra: Record<string, unknown> = {}) => ({
  day,
  title: `Reel ${day}`,
  hook: "Moses lifts his staff",
  script: "0–2 s: hook\n2–20 s: gameplay",
  voiceover: "Can you cross the sea?",
  caption: "Play now",
  hashtags: ["#bible", "games"],
  ...extra,
});
const block = (value: unknown) =>
  `Here is next week.\n\n\`\`\`reels\n${JSON.stringify(value)}\n\`\`\``;

// Sunday 22 November 2026 at night, when the Cron Trigger runs.
const SUNDAY = new Date("2026-11-22T20:00:00Z");
const WEEK = [
  "2026-11-23",
  "2026-11-24",
  "2026-11-25",
  "2026-11-26",
  "2026-11-27",
  "2026-11-28",
  "2026-11-29",
];

describe("weekly reels", () => {
  test("weeks start on Monday", () => {
    expect(mondayOf("2026-11-22")).toBe("2026-11-16"); // Sunday
    expect(mondayOf("2026-11-16")).toBe("2026-11-16");
    expect(mondayOf(new Date("2026-11-19T23:30:00Z"))).toBe("2026-11-16");
  });

  test("with nothing scheduled and 7 days ahead, Sunday's brief asks for next week, one a day", () => {
    expect(horizonEnd(SUNDAY, 7)).toBe("2026-11-29");
    expect(daysToMake(SUNDAY, 7)).toEqual(WEEK);
  });

  test("15 days ahead, with reels up to 4 days from now: the rest, after the last one", () => {
    // Joan's example: reels until Thursday 26, keep them ready for 15 days (to 7 December).
    expect(daysToMake(SUNDAY, 15, ["2026-11-24", "2026-11-26"])).toEqual([
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
    ]);
  });

  test("past reels don't count, a reel today starts the pace, and reels far enough mean nothing to make", () => {
    expect(daysToMake(SUNDAY, 7, ["2026-11-10", "2026-11-21"])).toEqual(WEEK);
    expect(daysToMake(SUNDAY, 7, ["2026-11-22"])).toEqual(WEEK);
    expect(daysToMake(SUNDAY, 7, ["2026-11-27"])).toEqual(["2026-11-28", "2026-11-29"]);
    expect(daysToMake(SUNDAY, 7, ["2026-11-29"])).toEqual([]);
    expect(daysToMake(SUNDAY, 7, ["2026-12-20"])).toEqual([]);
  });

  test("the days already scheduled ahead, for the brief to leave alone", () => {
    expect(
      scheduledAhead(SUNDAY, 7, ["2026-11-22", "2026-11-24", "2026-11-24", "2026-11-30"]),
    ).toEqual(["2026-11-24"]);
  });

  test("the settings fall back to Sunday and 7 days", () => {
    expect(reelSchedule(null)).toEqual({ daysAhead: 7, checkWeekday: 0, autoSchedule: false });
    expect(reelSchedule({ days_ahead: 15, check_weekday: 3 })).toEqual({
      daysAhead: 15,
      checkWeekday: 3,
      autoSchedule: false,
    });
    expect(reelSchedule({ days_ahead: 90, check_weekday: 9 })).toEqual({
      daysAhead: 7,
      checkWeekday: 0,
      autoSchedule: false,
    });
    expect(briefLabel(0)).toBe("every Sunday night");
    expect(briefLabel(3)).toBe("every Wednesday night");
  });

  test("the brief goes on the night the team picked, with weekly reels on", () => {
    expect(isBriefNight(null, SUNDAY)).toBe(false);
    expect(isBriefNight({ weekly_reels: false }, SUNDAY)).toBe(false);
    expect(isBriefNight({ weekly_reels: true }, SUNDAY)).toBe(true);
    expect(isBriefNight({ weekly_reels: true, check_weekday: 0 }, SUNDAY)).toBe(true);
    expect(isBriefNight({ weekly_reels: true, check_weekday: 3 }, SUNDAY)).toBe(false);
    // Wednesday 25 November at 22:00 UTC
    expect(
      isBriefNight({ weekly_reels: true, check_weekday: 3 }, new Date("2026-11-25T22:00:00Z")),
    ).toBe(true);
  });

  test("the brief names the days and carries the format, or falls back to the conversation's", () => {
    const withFormat = weeklyBriefPrompt(WEEK, "  15 seconds, Catalan voice  ");
    expect(withFormat).toContain("Monday 23 November");
    expect(withFormat).toContain("Sunday 29 November");
    expect(withFormat).toContain("Our reel format:\n15 seconds, Catalan voice");
    expect(weeklyBriefPrompt(WEEK, "")).toContain("haven't set a reel format");
  });

  test("a reels block becomes the plan", () => {
    const plan = parseReelPlan(block([reel("2026-11-23"), reel("2026-11-25")]));
    expect(plan).toHaveLength(2);
    expect(plan![0]).toEqual({
      publishOn: "2026-11-23",
      title: "Reel 2026-11-23",
      hook: "Moses lifts his staff",
      script: "0–2 s: hook\n2–20 s: gameplay",
      voiceover: "Can you cross the sea?",
      caption: "Play now",
      hashtags: ["#bible", "#games"],
      video: "",
    });
    // An object with a reels list, hashtags as one string
    expect(
      parseReelPlan(block({ reels: [reel("2026-11-27", { hashtags: "#a b" })] }))![0].hashtags,
    ).toEqual(["#a", "#b"]);
  });

  test("no block, broken JSON, or reels without a day or title: no plan", () => {
    expect(parseReelPlan(null)).toBeNull();
    expect(parseReelPlan("Just talking about reels.")).toBeNull();
    expect(parseReelPlan("```reels\n[{]\n```")).toBeNull();
    expect(
      parseReelPlan(block([reel("next monday"), reel("2026-11-23", { title: " " })])),
    ).toBeNull();
    expect(parseReelPlan(block([reel("2026-11-23"), { day: "2026-11-25" }]))).toHaveLength(1);
  });

  test("never more reels than the longest horizon needs", () => {
    expect(MAX_REELS).toBe(29);
    const many = Array.from({ length: 35 }, (_, i) =>
      reel(`2026-12-${String(1 + (i % 31)).padStart(2, "0")}`),
    );
    expect(parseReelPlan(block(many))).toHaveLength(MAX_REELS);
  });

  test("Claude is told how to hand over a plan", () => {
    expect(videoSystemPrompt()).toContain(REELS_BLOCK_DOCS);
    expect(videoSystemPrompt()).toContain("weekly brief");
  });
});

describe("weekly reels in the Build chat", () => {
  test("the brief asks for finished videos in the repo, posted nowhere, and a reels block", () => {
    const prompt = buildBriefPrompt(WEEK, " 15 s, Catalan voice ", "https://bgp-exodus.pages.dev");
    expect(prompt).toContain("Monday 23 November");
    expect(prompt).toContain("Our reel format:\n15 s, Catalan voice");
    expect(prompt).toContain("public/shorts/");
    expect(prompt).toContain("Don't post or schedule anything");
    expect(prompt).toContain("https://bgp-exodus.pages.dev");
    expect(prompt).toContain("language `reels`");
    expect(prompt).toContain('"video"');
    expect(prompt).toContain("finish the earliest days first");
    expect(prompt).not.toContain("\n\n\n");
    expect(buildBriefPrompt(WEEK, "", null)).toContain("already follows for its shorts");
  });

  test("with scheduling on, the brief has Claude schedule each reel without asking", () => {
    const prompt = buildBriefPrompt(WEEK, "", null, [], true);
    expect(prompt).not.toContain("Don't post or schedule anything");
    expect(prompt).toContain("Schedule each finished reel for its day yourself, without asking us");
    expect(prompt).toContain("never post them right away");
    expect(prompt).toContain("Don't move or cancel anything already scheduled");
    expect(prompt).toContain("don't set one up or sign up anywhere");
    expect(prompt).not.toContain("\n\n\n");
    expect(buildBriefPrompt(WEEK, "", null, [], false)).toContain(
      "Don't post or schedule anything",
    );
  });

  test("scheduling is off unless the team turned it on", () => {
    expect(reelSchedule(null).autoSchedule).toBe(false);
    expect(reelSchedule({ auto_schedule: "true" }).autoSchedule).toBe(false);
    expect(reelSchedule({ auto_schedule: true }).autoSchedule).toBe(true);
  });

  test("only the brief's own Build messages keep reels", () => {
    expect(isReelsBrief({ purpose: REELS_BRIEF_PURPOSE, days: WEEK })).toBe(true);
    expect(isReelsBrief({ purpose: "screenshots" })).toBe(false);
    expect(isReelsBrief(null)).toBe(false);
    expect(isReelsBrief("reels")).toBe(false);
  });

  test("a reel's video is put on the game's preview", () => {
    const preview = "https://bgp-bible-rpg.pages.dev";
    expect(videoUrl("shorts/eden-naming.mp4", preview)).toBe(`${preview}/shorts/eden-naming.mp4`);
    expect(videoUrl("public/shorts/eden naming.mp4", preview)).toBe(
      `${preview}/shorts/eden%20naming.mp4`,
    );
    expect(videoUrl("/shorts/a.mp4", `${preview}/`)).toBe(`${preview}/shorts/a.mp4`);
    expect(videoUrl(`${preview}/shorts/a.mp4`, null)).toBe(`${preview}/shorts/a.mp4`);
    expect(videoUrl("http://example.com/a.mp4", preview)).toBeNull();
    expect(videoUrl("javascript:alert(1)", preview)).toBeNull();
    expect(videoUrl("../secrets.mp4", preview)).toBeNull();
    expect(videoUrl("shorts/a.mp4", null)).toBeNull();
    expect(videoUrl("  ", preview)).toBeNull();
  });

  test("the reels block keeps each reel's video", () => {
    const reels = parseReelPlan(
      block([reel("2026-11-23", { video: "shorts/a.mp4" }), reel("2026-11-25")]),
    );
    expect(reels?.map((r) => r.video)).toEqual(["shorts/a.mp4", ""]);
  });
});

describe("weekly reels next to the team's own schedule", () => {
  test("the brief names the days already scheduled, to leave alone", () => {
    const scheduled = ["2026-11-22", "2026-11-24", "2026-11-26"];
    const prompt = buildBriefPrompt(
      daysToMake(SUNDAY, 7, scheduled),
      "",
      null,
      scheduledAhead(SUNDAY, 7, scheduled),
    );
    expect(prompt).toContain(
      "one for each of these days: Friday 27 November, Saturday 28 November, Sunday 29 November.",
    );
    expect(prompt).toContain(
      "These days already have a reel scheduled: Tuesday 24 November, Thursday 26 November. Leave them as they are.",
    );
    expect(prompt).toContain("don't make a reel for a day that already has one");
    expect(prompt).not.toContain("\n\n\n");
  });

  test("with nothing scheduled the brief asks for every reel day", () => {
    const prompt = buildBriefPrompt(WEEK, "", null);
    expect(prompt).toContain(
      "Monday 23 November, Tuesday 24 November, Wednesday 25 November, Thursday 26 November, Friday 27 November, Saturday 28 November, Sunday 29 November.",
    );
    expect(prompt).not.toContain("already have a reel scheduled");
  });
});
