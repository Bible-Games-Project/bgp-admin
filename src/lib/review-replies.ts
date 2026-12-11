// The Reviews page's "Draft replies with Ruben": the reviews waiting for a reply, written
// into one message for Ruben, who answers with a reply_review button per review
// (REVIEW_REPLY_GUIDE in assistant.ts says how he writes them).

import { MAX_PROMPT_CHARS } from "./agent";
import { REVIEW_STORE_LABELS, awaitsReply, type StoreReview } from "./reviews";

/** A review's text is cut to this in the message, so more reviews fit in one go. */
const MAX_REVIEW_CHARS = 400;

export type WaitingReview = { app: { id: string; name: string }; review: StoreReview };

/**
 * The message asking Ruben for replies to the reviews that wait for one, oldest first, as
 * many as fit in a message. `left` is how many didn't fit, for a second round.
 */
export function reviewRepliesPrompt(
  items: WaitingReview[],
  maxChars = MAX_PROMPT_CHARS,
): { prompt: string; count: number; left: number } {
  const waiting = items
    .filter(({ review }) => awaitsReply(review))
    .sort((a, b) => b.review.date.localeCompare(a.review.date));
  const head =
    "Write a kind reply to each of these reviews that are waiting for one, in the review's language, as a reply button for each.";
  const blocks: string[] = [];
  let length = head.length;
  for (const { app, review } of waiting) {
    const block = reviewBlock(blocks.length + 1, app, review);
    // Room for the closing line about the ones left.
    if (length + block.length + 2 + 120 > maxChars) break;
    blocks.push(block);
    length += block.length + 2;
  }
  const left = waiting.length - blocks.length;
  const tail = left
    ? `\n\n${left} more wait after these; I'll ask for them once these are sent.`
    : "";
  return { prompt: [head, ...blocks].join("\n\n") + tail, count: blocks.length, left };
}

function reviewBlock(n: number, app: WaitingReview["app"], r: StoreReview): string {
  const rating =
    r.stars != null
      ? `${r.stars}★`
      : r.recommended === false
        ? "not recommended"
        : r.recommended
          ? "recommended"
          : "no rating";
  const where = [r.language, r.country].filter(Boolean).join(", ");
  const words = [r.title.trim(), r.text.trim()].filter(Boolean).join(" — ");
  const text = words.length > MAX_REVIEW_CHARS ? `${words.slice(0, MAX_REVIEW_CHARS)}…` : words;
  const lines = [
    `${n}. ${app.name} · ${REVIEW_STORE_LABELS[r.store]} · ${rating} · ${r.date.slice(0, 10)}${where ? ` · ${where}` : ""}`,
    `appId ${app.id} · store ${r.store} · reviewId ${r.id}${r.store === "steam" && r.url ? ` · ${r.url}` : ""}`,
    `"${text}"`,
  ];
  return lines.join("\n");
}
