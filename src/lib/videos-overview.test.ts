import { describe, expect, test } from "bun:test";
import { brandName, utcMs, videosOverview } from "./videos-overview";

const now = new Date("2026-12-27T14:00:00Z");
const eden = { id: "eden", name: "Eden to Heaven" };
const djg = { id: "djg", name: "Didactic Jesus Game" };
const exodus = { id: "exodus", name: "Exodus" };

const users = {
  profiles: [
    {
      username: "Brand_2_BibleFun",
      social_accounts: { tiktok: { display_name: "Fun", reauth_required: true }, facebook: "" },
    },
    {
      username: "Brand_1_RPG",
      social_accounts: { youtube: { display_name: "RPG" }, instagram: { display_name: "RPG" } },
    },
    { username: "Brand_3_PolygonBible", social_accounts: { pinterest: null } },
  ],
};
const line = (over: Record<string, unknown>) => ({
  profile_username: "Brand_1_RPG",
  platform: "youtube",
  upload_timestamp: "2026-12-26T16:52:00",
  success: true,
  post_title: "Eve's name #Shorts",
  job_id: "job-eden-1",
  ...over,
});
const planned = (over: Record<string, unknown>) => ({
  profile_username: "Brand_1_RPG",
  job_id: "job-next-1",
  scheduled_date: "2026-12-28T16:52:00",
  title: "The ark",
  platforms: ["instagram"],
  ...over,
});
const overview = (over: Partial<Parameters<typeof videosOverview>[0]> = {}) =>
  videosOverview({ users, schedule: {}, history: {}, jobs: [], now, ...over });

describe("every brand's reels", () => {
  test("the brands with their connected networks and the ones to connect again", () => {
    const { brands } = overview();
    expect(brands.map((b) => [b.profile, b.networks, b.reconnect])).toEqual([
      ["Brand_1_RPG", ["youtube", "instagram"], []],
      ["Brand_2_BibleFun", ["tiktok"], ["tiktok"]],
      ["Brand_3_PolygonBible", [], []],
    ]);
  });

  test("one reel's networks are one post, at the hour of the last", () => {
    const { pending, pendingTotal, brands } = overview({
      schedule: {
        scheduled_posts: [
          planned({
            job_id: "job-next-2",
            scheduled_date: "2026-12-28T08:52:00",
            platforms: ["youtube"],
          }),
          planned({}),
          planned({
            job_id: "job-next-3",
            scheduled_date: "2026-12-29T16:52:00",
            title: "The flood",
          }),
          planned({ job_id: "job-old-1", scheduled_date: "2026-12-27T13:00:00Z", title: "Gone" }),
        ],
      },
    });
    expect(pending.map((p) => [p.title, p.at, p.platforms])).toEqual([
      ["The ark", "2026-12-28T16:52:00.000Z", ["youtube", "instagram"]],
      ["The flood", "2026-12-29T16:52:00.000Z", ["instagram"]],
    ]);
    expect(pendingTotal).toBe(2);
    expect(brands[0]).toMatchObject({
      pending: 2,
      nextAt: "2026-12-28T16:52:00.000Z",
      lastAt: "2026-12-29T16:52:00.000Z",
    });
  });

  test("published: links, views, and a network that failed unless another try worked", () => {
    const { published } = overview({
      history: {
        history: [
          line({ post_url: "https://youtu.be/x" }),
          line({ platform: "tiktok", success: false, error_message: "Token expired" }),
          line({ platform: "instagram", success: false, error_message: "Timeout" }),
          line({ platform: "instagram", post_url: "javascript:alert(1)" }),
        ],
      },
      jobs: [{ job: "job-eden-1", game: eden, views: 120 }],
    });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      title: "Eve's name",
      game: eden,
      views: 120,
      platforms: ["youtube", "instagram"],
      links: [{ platform: "youtube", url: "https://youtu.be/x" }],
      failed: [{ platform: "tiktok", error: "Token expired" }],
    });
  });

  test("a brand with one game gives it to its posts; a shared one only to the known ones", () => {
    const fun = { profile_username: "Brand_2_BibleFun" };
    const { brands, pending } = overview({
      history: {
        history: [
          line({}),
          line({ ...fun, job_id: "job-djg-1", post_title: "Zacchaeus" }),
          line({ ...fun, job_id: "job-exo-1", post_title: "Bronze serpent" }),
        ],
      },
      schedule: { scheduled_posts: [planned({}), planned({ ...fun, title: "Manna" })] },
      jobs: [
        { job: "job-eden-1", game: eden, views: null },
        { job: "job-djg-1", game: djg, views: null },
        { job: "job-exo-1", game: exodus, views: null },
      ],
    });
    expect(brands.map((b) => b.games)).toEqual([[eden], [djg, exodus], []]);
    expect(pending.map((p) => [p.title, p.game])).toEqual([
      ["The ark", eden],
      ["Manna", null],
    ]);
  });

  test("without the brands' list, the ones the posts name still show", () => {
    const { brands } = overview({
      users: undefined,
      schedule: { scheduled_posts: [planned({})] },
      history: "nonsense",
    });
    expect(brands).toMatchObject([{ profile: "Brand_1_RPG", networks: [], pending: 1 }]);
  });

  test("Upload-Post's dates are UTC when they don't say", () => {
    expect(utcMs("2026-12-28T16:52:00")).toBe(Date.parse("2026-12-28T16:52:00Z"));
    expect(utcMs("2026-12-28 16:52:00")).toBe(Date.parse("2026-12-28T16:52:00Z"));
    expect(utcMs("2026-12-28T17:52:00+01:00")).toBe(Date.parse("2026-12-28T16:52:00Z"));
    expect(utcMs(null)).toBeNaN();
  });

  test("a profile's name for people", () => {
    expect(brandName("Brand_1_RPG")).toBe("Brand 1 RPG");
  });
});
