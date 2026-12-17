import { describe, expect, test } from "bun:test";
import { digestReview } from "./monitor";
import type { StoreReview } from "./reviews";

const review = (over: Partial<StoreReview>): StoreReview => ({
  store: "app_store",
  id: "as:1",
  stars: 4,
  recommended: null,
  title: "Bonito",
  text: "Me gusta",
  author: null,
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

describe("digestReview", () => {
  test("keeps the reply already sent, so Ruben can rewrite it", () => {
    const d = digestReview(review({ reply: { text: "¡Gracias!", date: null, pending: true } }));
    expect(d.reply).toEqual({ text: "¡Gracias!", pending: true });
    expect(d.waiting).toBe(false);
  });

  test("no reply yet", () => {
    const d = digestReview(review({}));
    expect(d.reply).toBeNull();
    expect(d.waiting).toBe(true);
  });

  test("cuts a long reply", () => {
    const d = digestReview(review({ reply: { text: "y".repeat(2000), date: null } }));
    expect(d.reply?.text.length).toBeLessThan(700);
    expect(d.reply?.pending).toBe(false);
  });
});
