import { describe, expect, test } from "bun:test";
import { reviewRepliesPrompt, type WaitingReview } from "./review-replies";
import type { StoreReview } from "./reviews";

const review = (over: Partial<StoreReview>): StoreReview => ({
  store: "google_play",
  id: "gp:1",
  stars: 5,
  recommended: null,
  title: "",
  text: "Me encanta",
  author: "Ana",
  country: "Spain",
  language: "Spanish",
  date: "2026-12-01T10:00:00Z",
  edited: false,
  version: null,
  device: null,
  hoursPlayed: null,
  reply: null,
  url: null,
  canReply: true,
  ...over,
});
const app = { id: "11111111-1111-4111-8111-111111111111", name: "Exodus" };

describe("reviewRepliesPrompt", () => {
  test("lists the waiting reviews, newest first, with what a reply needs", () => {
    const items: WaitingReview[] = [
      { app, review: review({ id: "old", date: "2026-10-01T00:00:00Z", stars: 2 }) },
      { app, review: review({ id: "new", store: "app_store", title: "Great", text: "Fun" }) },
      // Answered already, and a bare rating: nothing to write.
      { app, review: review({ id: "done", reply: { text: "Thanks", date: null } as never }) },
      { app, review: review({ id: "bare", text: "" }) },
    ];
    const { prompt, count, left } = reviewRepliesPrompt(items);
    expect(count).toBe(2);
    expect(left).toBe(0);
    expect(prompt.indexOf("reviewId new")).toBeLessThan(prompt.indexOf("reviewId old"));
    expect(prompt).toContain(`appId ${app.id} · store app_store · reviewId new`);
    expect(prompt).toContain('"Great — Fun"');
    expect(prompt).toContain("2★");
    expect(prompt).not.toContain("reviewId done");
    expect(prompt).not.toContain("reviewId bare");
    expect(prompt).not.toContain("more wait");
  });

  test("gives Steam reviews their link, since they are answered on Steam", () => {
    const { prompt } = reviewRepliesPrompt([
      {
        app,
        review: review({
          store: "steam",
          stars: null,
          recommended: false,
          url: "https://steamcommunity.com/x",
          canReply: false,
        }),
      },
    ]);
    expect(prompt).toContain("not recommended");
    expect(prompt).toContain("https://steamcommunity.com/x");
  });

  test("stops at the message limit and says how many are left", () => {
    const items = Array.from({ length: 40 }, (_, i) => ({
      app,
      review: review({ id: `r${i}`, text: "x".repeat(900) }),
    }));
    const { prompt, count, left } = reviewRepliesPrompt(items, 5000);
    expect(prompt.length).toBeLessThanOrEqual(5000);
    expect(count + left).toBe(40);
    expect(left).toBeGreaterThan(0);
    expect(prompt).toContain(`${left} more wait`);
    expect(prompt).toContain(`${"x".repeat(380)}`);
    expect(prompt).not.toContain("x".repeat(500));
  });
});
