// The Reviews page's "Draft replies with Ruben": the reviews waiting for a reply, written
// into one message for Ruben, who answers with a reply_review button per review
// (REVIEW_REPLY_GUIDE in assistant.ts says how he writes them). And the page's own box,
// where the person tells Ruben what to reply and how, or to redo replies already sent.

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

/** Replies already sent are cut to this in the message. */
const MAX_REPLY_CHARS = 300;

/**
 * The person's own words for Ruben from the Reviews page, with the reviews the filters show
 * (that a reply can go to), newest first and as many as fit, each with the reply it already
 * has, so "redo the Didactic Jesus Game replies, shorter" has what it needs.
 */
export function reviewInstructionPrompt(
  instruction: string,
  items: WaitingReview[],
  maxChars = MAX_PROMPT_CHARS,
): { prompt: string; count: number; left: number } {
  const words = instruction.trim();
  const shown = items
    .filter(({ review }) => review.canReply && (review.title.trim() || review.text.trim()))
    .sort((a, b) => b.review.date.localeCompare(a.review.date));
  const head = `${words}\n\n(From the Reviews page. The reviews it shows that can get a reply, newest first, with the reply each already has. For each one my words are about, a reply_review button; a review with a reply gets its new text.)`;
  const blocks: string[] = [];
  let length = head.length;
  for (const { app, review } of shown) {
    const block = reviewBlock(blocks.length + 1, app, review, true);
    if (length + block.length + 2 + 160 > maxChars) break;
    blocks.push(block);
    length += block.length + 2;
  }
  const left = shown.length - blocks.length;
  const tail = !shown.length
    ? "\n\n(The page shows no review that can get a reply from the console.)"
    : left
      ? `\n\n(${left} older ones didn't fit here, and your reviews tool only has the last weeks. If my words are about one you can't see, tell me to type a word of it in the page's search box and ask again.)`
      : "";
  return { prompt: [head, ...blocks].join("\n\n") + tail, count: blocks.length, left };
}

function reviewBlock(
  n: number,
  app: WaitingReview["app"],
  r: StoreReview,
  withReply = false,
): string {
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
  if (withReply) {
    const reply = r.reply?.text.trim();
    lines.push(
      reply
        ? `Current reply${r.reply?.pending ? " (Apple is still checking it)" : ""}: "${reply.length > MAX_REPLY_CHARS ? `${reply.slice(0, MAX_REPLY_CHARS)}…` : reply}"`
        : "No reply yet.",
    );
  }
  return lines.join("\n");
}
