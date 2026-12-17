import { describe, expect, test } from "bun:test";
import {
  networkName,
  numbersLabel,
  pickedReelsMessage,
  postTimeLabel,
  readChannel,
  scheduledPostDays,
  scheduledReels,
} from "./scheduled-reels";

const channel = {
  account: "team@example.com",
  profile: "Brand_1_RPG",
  timezone: "Europe/Madrid",
};
const entry = (
  id: string,
  at: string,
  platforms: string[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  at,
  title: `Did you know ${id}? #Shorts`,
  platforms,
  job: `job-${id}`,
  account: "team@example.com",
  profile: "Brand_1_RPG",
  ...extra,
});
const now = new Date("2026-11-20T20:00:00Z");
const preview = "https://bgp-bible-rpg.pages.dev/";

describe("scheduled reels", () => {
  test("lists the upcoming posts in order, with their video on the preview", () => {
    const r = scheduledReels(
      [
        entry("eden-rib", "2026-11-24T17:00:00.000Z", ["youtube", "instagram"], {
          title: "Did you know Eve was made from Adam's rib? 🦴 | Bible Story #Shorts",
        }),
        entry("eden-naming", "2026-11-22T17:00:00.000Z", ["youtube", "tiktok"]),
      ],
      channel,
      preview,
      now,
    );
    expect(r.upcoming.map((p) => p.id)).toEqual(["eden-naming", "eden-rib"]);
    expect(r.upcoming[1].title).toBe("Did you know Eve was made from Adam's rib? 🦴");
    expect(r.upcoming[0]).toEqual({
      id: "eden-naming",
      number: null,
      title: "Did you know eden-naming?",
      at: "2026-11-22T17:00:00.000Z",
      platforms: ["youtube", "tiktok"],
      profile: "Brand_1_RPG",
      videoUrl: "https://bgp-bible-rpg.pages.dev/shorts/eden-naming.mp4",
      thumbnailUrl: "https://bgp-bible-rpg.pages.dev/shorts/eden-naming.jpg",
      jobs: ["job-eden-naming"],
    });
    expect(r.past).toEqual([]);
    expect(r.timeZone).toBe("Europe/Madrid");
    expect(r.profile).toBe("Brand_1_RPG");
  });

  test("leaves out cancelled posts and those of another account", () => {
    const r = scheduledReels(
      [
        entry("eden-naming", "2027-11-01T17:00:00.000Z", ["youtube"], {
          account: "old@example.com",
          cancelled: "2026-11-20: cancelled at Upload-Post",
        }),
        entry("eden-rib", "2027-11-02T17:00:00.000Z", ["youtube"], { account: "old@example.com" }),
        entry("cain", "2026-11-30T17:00:00.000Z", ["youtube"], { cancelled: true }),
        entry("eden-naming", "2026-11-22T17:00:00.000Z", ["youtube"]),
      ],
      channel,
      preview,
      now,
    );
    expect(r.upcoming.map((p) => `${p.id} ${p.at}`)).toEqual([
      "eden-naming 2026-11-22T17:00:00.000Z",
    ]);
  });

  test("shows one short at one time as one post with all its networks", () => {
    const r = scheduledReels(
      [
        entry("eden-naming", "2026-11-22T17:00:00.000Z", ["youtube"]),
        entry("eden-naming", "2026-11-22T17:00:00Z", ["instagram", "youtube"]),
      ],
      channel,
      preview,
      now,
    );
    expect(r.upcoming).toHaveLength(1);
    expect(r.upcoming[0].platforms).toEqual(["youtube", "instagram"]);
  });

  test("keeps every past post, newest first", () => {
    const r = scheduledReels(
      [
        entry("old", "2026-10-01T17:00:00Z", ["youtube"]),
        entry("a", "2026-11-18T17:00:00Z", ["youtube"]),
        entry("b", "2026-11-20T17:00:00Z", ["youtube"]),
      ],
      channel,
      preview,
      now,
    );
    expect(r.past.map((p) => p.id)).toEqual(["b", "a", "old"]);
    expect(r.upcoming).toEqual([]);
  });

  test("lists the shorts made but not scheduled, once each", () => {
    const r = scheduledReels(
      [
        entry("eden-naming", "2026-11-22T17:00:00Z", ["youtube"]),
        entry("eden-rib", "2026-11-24T17:00:00Z", ["youtube"], { cancelled: true }),
      ],
      channel,
      preview,
      now,
      [
        { id: "eden-naming", title: "Did you know Adam named the animals? 🦁" },
        { id: "eden-rib", title: "Did you know Eve was made from Adam's rib? 🦴" },
        { id: "eden-rib", title: "again" },
        { id: "../x" },
        null,
        { id: "cain-mark" },
      ],
    );
    // Newest (last in shorts.json) first; each keeps its number.
    expect(r.unscheduled).toEqual([
      {
        id: "cain-mark",
        number: 3,
        title: "cain-mark",
        videoUrl: "https://bgp-bible-rpg.pages.dev/shorts/cain-mark.mp4",
        thumbnailUrl: "https://bgp-bible-rpg.pages.dev/shorts/cain-mark.jpg",
      },
      {
        id: "eden-rib",
        number: 2,
        title: "Did you know Eve was made from Adam's rib? 🦴",
        videoUrl: "https://bgp-bible-rpg.pages.dev/shorts/eden-rib.mp4",
        thumbnailUrl: "https://bgp-bible-rpg.pages.dev/shorts/eden-rib.jpg",
      },
    ]);
    // The scheduled one keeps its number too.
    expect(r.upcoming.map((p) => `${p.id} #${p.number}`)).toEqual(["eden-naming #1"]);
    expect(scheduledReels([], channel, null, now).unscheduled).toEqual([]);
  });

  test("copes with no preview, no channel and junk", () => {
    const r = scheduledReels(
      [
        null,
        "x",
        { id: "../etc", at: "2026-11-22T17:00:00Z" },
        { id: "ok", at: "not a date" },
        {
          id: "fine",
          at: "2026-11-22T17:00:00Z",
          platforms: "youtube",
          account: "any@example.com",
        },
      ],
      null,
      null,
      now,
    );
    expect(r.upcoming).toEqual([
      {
        id: "fine",
        number: null,
        title: "fine",
        at: "2026-11-22T17:00:00.000Z",
        platforms: ["youtube"],
        profile: null,
        videoUrl: null,
        thumbnailUrl: null,
        jobs: [],
      },
    ]);
    expect(scheduledReels({ not: "a list" }, channel, preview, now).upcoming).toEqual([]);
  });

  test("tells the Build chat exactly which reels were picked", () => {
    expect(
      pickedReelsMessage(
        [
          {
            number: 4,
            id: "cain-offering",
            title: "Did you know why God accepted Abel's offering?",
          },
          {
            number: 3,
            id: "eden-figleaves",
            title: "Did you know the first clothes were fig leaves?",
          },
        ],
        "  El 3 i el 4 em molen ",
      ),
    ).toBe(
      [
        "El 3 i el 4 em molen",
        "",
        "Reels I picked in the Testing tab of the Videos page (3 and 4; the number is the reel's place in tools/shorts/shorts.json):",
        "- #3 eden-figleaves: Did you know the first clothes were fig leaves?",
        "- #4 cain-offering: Did you know why God accepted Abel's offering?",
      ].join("\n"),
    );
    expect(pickedReelsMessage([{ number: 7, id: "x", title: "X" }], "").split("\n")[0]).toBe(
      "I like this one.",
    );
    expect(numbersLabel([1, 2, 5])).toBe("1, 2 and 5");
  });

  test("falls back to Madrid for an unknown time zone", () => {
    expect(readChannel({ timezone: "Mars/Olympus" }).timeZone).toBe("Europe/Madrid");
    expect(readChannel({ timezone: "America/New_York" }).timeZone).toBe("America/New_York");
  });

  test("labels", () => {
    expect(postTimeLabel("2026-11-22T17:00:00.000Z", "Europe/Madrid")).toBe(
      "Sunday 22 November, 18:00",
    );
    expect(networkName("tiktok")).toBe("TikTok");
    expect(networkName("mastodon")).toBe("Mastodon");
  });
});

describe("scheduled reels from the other log (Exodus's scripts/reels/schedule.json)", () => {
  const exodus = {
    target: {
      profile: "Brand_2_BibleFun",
      platforms: ["youtube", "tiktok", "instagram", "facebook", "pinterest"],
    },
    posts: [
      { date: "2026-11-19T17:00:00Z", id: "05-locusts", job: "aaaaaaaa11" },
      { date: "2026-11-21T17:00:00Z", id: "07-bronze-serpent", job: "bbbbbbbb22" },
      { date: "2026-11-22T17:00:00Z", id: "08-sandals", job: "cccccccc33", cancelled: true },
      { date: "not a date", id: "09-gleaning", job: "dddddddd44" },
      { date: "2026-11-21T17:00:00Z", id: "../etc", job: "eeeeeeee55" },
    ],
  };
  const exodusNow = new Date("2026-11-20T20:00:00Z");

  test("shows its posts with the target's networks and profile, numbered by episode", () => {
    const r = scheduledReels(
      undefined,
      undefined,
      "https://exodus.pages.dev",
      exodusNow,
      undefined,
      exodus,
    );
    expect(r.profile).toBe("Brand_2_BibleFun");
    expect(r.upcoming).toEqual([
      {
        id: "07-bronze-serpent",
        number: 7,
        title: "Bronze serpent",
        at: "2026-11-21T17:00:00.000Z",
        platforms: ["youtube", "tiktok", "instagram", "facebook", "pinterest"],
        profile: "Brand_2_BibleFun",
        videoUrl: "https://exodus.pages.dev/reels/07-bronze-serpent.mp4",
        thumbnailUrl: null,
        jobs: ["bbbbbbbb22"],
      },
    ]);
    expect(r.past.map((p) => [p.id, p.number, p.jobs])).toEqual([
      ["05-locusts", 5, ["aaaaaaaa11"]],
    ]);
    expect(r.unscheduled).toEqual([]);
  });

  test("sits next to published.json without changing its posts", () => {
    const published = [
      {
        id: "eden-rib",
        at: "2026-11-24T17:00:00.000Z",
        title: "Eve #Shorts",
        platforms: ["youtube"],
        job: "job-eden-rib",
        profile: "Brand_1_RPG",
      },
    ];
    const r = scheduledReels(
      published,
      { profile: "Brand_1_RPG" },
      null,
      exodusNow,
      undefined,
      exodus,
    );
    expect(r.profile).toBe("Brand_1_RPG");
    expect(r.upcoming.map((p) => [p.id, p.profile])).toEqual([
      ["07-bronze-serpent", "Brand_2_BibleFun"],
      ["eden-rib", "Brand_1_RPG"],
    ]);
  });

  test("an unreadable log adds nothing", () => {
    for (const raw of [undefined, null, "x", { posts: "x" }, { target: 3, posts: [null, 4] }]) {
      const r = scheduledReels(undefined, undefined, null, exodusNow, undefined, raw);
      expect(r.upcoming).toEqual([]);
      expect(r.past).toEqual([]);
    }
  });
});

describe("days that already have a reel", () => {
  test("reads both logs, without cancelled posts or another account's, each day once", () => {
    const days = scheduledPostDays(
      [
        entry("eden-rib", "2026-11-24T17:00:00.000Z", ["youtube"]),
        entry("eden-rib", "2026-11-24T17:00:00.000Z", ["instagram"]),
        entry("old", "2026-11-25T17:00:00.000Z", ["youtube"], { account: "old@example.com" }),
        entry("gone", "2026-11-26T17:00:00.000Z", ["youtube"], { cancelled: true }),
      ],
      channel,
      {
        target: { profile: "Brand_2_BibleFun" },
        posts: [
          { date: "2026-11-23T20:00:00Z", id: "06-shining-face", job: "a" },
          { date: "2026-11-24T20:00:00Z", id: "22-golden-calf", job: "b" },
          { date: "not a date", id: "x" },
        ],
      },
    );
    expect(days).toEqual(["2026-11-23", "2026-11-24"]);
  });

  test("no logs, no days", () => {
    expect(scheduledPostDays(undefined, undefined, undefined)).toEqual([]);
    expect(scheduledPostDays({}, null, { posts: "x" })).toEqual([]);
  });
});

describe("Didactic Jesus Game's log (video/schedule.json)", () => {
  const djgPreview = "https://bgp-didactic-jesus-game-android.pages.dev";
  const schedule = [
    {
      date: "2026-12-20",
      time: "23:00",
      id: "cana-jars",
      title: "How much wine did Jesus really make at Cana? 🍷",
      job_id: "7ad3d9815b8e47c6b941edceda45a20b",
      at: "2026-12-16T14:49:19.153Z",
    },
    {
      date: "2026-12-16",
      time: "23:00",
      id: "magi-how-many",
      title: "How many wise men really came to Jesus? 🌟",
      job_id: "23aa15cf85234259b11289ef7adf5773",
      at: "2026-12-15T14:59:00.561Z",
    },
    { date: "20 Dec", time: "23:00", id: "bad-date", title: "x" },
    { date: "2026-12-21", time: "23:00", id: "../escape", title: "x" },
  ];
  const config = {
    uploadPost: {
      profile: "Brand_2_BibleFun",
      platforms: ["youtube", "tiktok", "instagram", "facebook", "pinterest"],
    },
  };
  const at = new Date("2026-12-17T09:00:00Z");

  test("shows its posts at their UTC time, with the networks and profile of video/config.json", () => {
    const r = scheduledReels(undefined, undefined, djgPreview, at, undefined, undefined, {
      schedule,
      config,
    });
    expect(r.upcoming).toEqual([
      {
        id: "cana-jars",
        number: null,
        title: "How much wine did Jesus really make at Cana? 🍷",
        at: "2026-12-20T23:00:00.000Z",
        platforms: ["youtube", "tiktok", "instagram", "facebook", "pinterest"],
        profile: "Brand_2_BibleFun",
        videoUrl: `${djgPreview}/review/cana-jars.mp4`,
        thumbnailUrl: `${djgPreview}/review/cana-jars.jpg`,
        jobs: ["7ad3d9815b8e47c6b941edceda45a20b"],
      },
    ]);
    expect(r.past.map((p) => p.id)).toEqual(["magi-how-many"]);
    expect(r.profile).toBe("Brand_2_BibleFun");
  });

  test("without video/config.json the posts still show, with no networks", () => {
    const r = scheduledReels(undefined, undefined, null, at, undefined, undefined, { schedule });
    expect(r.upcoming[0].platforms).toEqual([]);
    expect(r.upcoming[0].videoUrl).toBeNull();
    expect(r.profile).toBeNull();
  });

  test("anything that isn't a list shows nothing", () => {
    const r = scheduledReels(undefined, undefined, djgPreview, at, undefined, undefined, {
      schedule: { posts: [] },
      config: "nope",
    });
    expect(r.upcoming).toEqual([]);
    expect(r.past).toEqual([]);
  });

  test("its days count as taken for the daily brief", () => {
    expect(scheduledPostDays(undefined, undefined, undefined, schedule)).toEqual([
      "2026-12-16",
      "2026-12-20",
    ]);
  });
});
