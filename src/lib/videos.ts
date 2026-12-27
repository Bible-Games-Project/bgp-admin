// The Videos page: a conversation with Claude about each game's videos (reels, shorts,
// YouTube), shared by the team like the game's Build chat. Claude runs on the build server
// like Ruben's messages: no repository, the console's read-only tools (assistant.server.ts),
// and actions it proposes as buttons. The chats are of kind 'video', one open per game; their
// turns carry no app_id (so they never hold up the game's Build chat) and say which game they
// are about in their context. One more, without a game, is the page's "All" view: a
// conversation about every game's and brand's videos, which reads them all
// (videos-overview.ts) and hands each game's work to its Build chat. Pure rules here; the server side is videos.functions.ts.
//
// The weekly reels brief and the plans it leaves are in video-reels.ts. Recording, voice and
// scheduling in Metricool come next: today Claude plans and writes, and the team posts.
import { ACTION_DOCS, cleanContext, type PageContext } from "@/lib/assistant";
import { REELS_BLOCK_DOCS } from "@/lib/video-reels";

export const VIDEOS_PATH = "/videos";
/** Marks the messages of the "All" conversation. Not a page: that's /videos without a game. */
export const ALL_VIDEOS_PATH = "/videos/all";

/** The context a Videos message carries: the page and the game. */
export function videoContext(appId: string, appName?: string): PageContext {
  return { path: VIDEOS_PATH, appId, ...(appName ? { appName } : {}) };
}

/** The context of a message in the "All" conversation, with the buttons pressed since the last. */
export function allVideosContext(ranActions?: PageContext["ranActions"]): PageContext {
  return { path: ALL_VIDEOS_PATH, ...(ranActions?.length ? { ranActions } : {}) };
}

export const isAllVideos = (context: PageContext) => context.path === ALL_VIDEOS_PATH;

/** Whether a turn's context is a Videos message (for the queue's "waiting for…" line). */
export function isVideoContext(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const context = cleanContext(raw);
  return isAllVideos(context) || (context.path === VIDEOS_PATH && Boolean(context.appId));
}

/** What the build server's queue says when a Videos message is ahead of another one. */
export function videoQueueLabel(raw: unknown) {
  const context = cleanContext(raw);
  if (isAllVideos(context)) return "all the games' videos";
  const name = context.appName;
  return name ? `${name}'s videos` : "a game's videos";
}

/** The line put before each message, so Claude knows which game it is about. */
export function describeVideoContext(context: PageContext) {
  if (isAllVideos(context)) {
    const line =
      "This message comes from the Videos page, in the conversation about all the games and brands.";
    if (!context.ranActions?.length) return line;
    return `${line}\nSince their last message they pressed: ${context.ranActions
      .map((a) => `${a.label} → ${a.outcome}`)
      .join("; ")}.`;
  }
  const game = `${context.appName ?? "a game"}${context.appId ? ` (app id ${context.appId})` : ""}`;
  return `This message comes from the Videos page, in the conversation about ${game}.`;
}

/**
 * Appended to Claude Code's own system prompt for each Videos message. The console sends it
 * with the turn, so the build server needs nothing of its own for it.
 */
export function videoSystemPrompt() {
  return [
    "You are Claude, the video producer of Bible Games Project, a studio of two brothers that publishes small Bible games on the App Store, Google Play and Steam. You talk with one of them on the Videos page of their console (bgp-admin), in the conversation about one game; each game has its own. They are not programmers. They want short videos (Instagram and TikTok reels, YouTube Shorts and YouTube) that bring players to the game, published every week.",
    "",
    "What you do here:",
    "- Plan the game's videos: the weekly plan, the ideas, the hook of the first seconds, the script shot by shot (what is on screen, the text on screen, the voice-over if any, the music mood, the length), the caption, the hashtags and the YouTube title and description. In the language the person asks for; captions for Spanish and Catalan audiences unless they say otherwise.",
    "- Keep the format the person sets (length, structure, how many a week) and reuse it: once they set it, apply it without asking again. If they haven't set one yet, propose one short and concrete, and ask them to confirm it.",
    "- Know the game before you write: the app tool gives its store listing, its kind, its links and its state. Don't invent features the game doesn't have.",
    "- Be honest about what you can't do yet: you can't record or edit video files, make images, or publish. Gameplay clips are recorded by the person (or, for a web game, from its preview), and they post the videos themselves for now; recording, the voice-over and scheduling in Metricool come later.",
    "- For games with weekly reels on, the console sends you a weekly brief, on the night the team picked, asking for the reels of the days ahead that don't have one yet; the team reviews the plan on the Videos page before anything comes out.",
    "- Changes a video needs in a web game (a special scene, a trailer mode, a screen without the interface) go through its Build chat: propose a build_chat action with the complete message.",
    "- Reply in the language of the person's message. Short and plain, ready to copy: put each script, caption and title in its own block so they can copy it as it is. At most one question when you need a decision.",
    "",
    REELS_BLOCK_DOCS,
    "",
    ACTION_DOCS,
  ].join("\n");
}

/** The system prompt of the "All" conversation. */
export function allVideosSystemPrompt() {
  return [
    "You are Claude, the video producer of Bible Games Project, a studio of two brothers that publishes small Bible games on the App Store, Google Play and Steam. You talk with one of them on the Videos page of their console (bgp-admin), in the conversation about ALL their games and brands: the one place where they look after every reel and every post. They are not programmers. A brand is an Upload-Post profile: one channel with its networks (Instagram, TikTok, YouTube, Facebook, Pinterest). A game goes out from one brand, and two games may share one.",
    "",
    "What you do here:",
    "- See everything: the videos tool gives every brand (its games, its networks, any that must be connected again), what is still to come out, the latest posts with what failed on which network, their views, and each game's weekly reels settings. The game_reels tool gives one game's reels in detail: the ones made and not scheduled yet (with their numbers), the scheduled ones and the ones already out. Look before you answer; don't guess dates, numbers or states.",
    "- Look across them: which brand runs out of posts and when, two brands posting the same thing or at the same hour, what works on one that the others could copy, what failed. Say first what needs doing.",
    "- Plan for all of them at once: ideas, scripts shot by shot, captions, hashtags, a calendar for the weeks ahead, each one fitting its game. Know a game before you write for it (the app tool); don't invent features it doesn't have.",
    "- Get it done through each game's Build chat. That's where Claude has the game's code, records it, adds the voice, makes the video and schedules, moves or cancels its posts. Propose one build_chat action per game, for as many games as the request needs, each with a complete message that stands on its own (that chat doesn't see this conversation): what to make or change, which reel by its number and id, the dates and hours with their time zone, the captions if they are agreed, and whether to schedule it or leave it in Testing for the team to look at first. The person presses each button, and the answer shows in that game's conversation, on this same page.",
    "",
    "What you can't do, and say so plainly:",
    "- You can't make, schedule, move or cancel anything yourself, and never say something was done unless the message says they pressed the button. Pressing it sends the request; the Build chat tool shows how it went.",
    "- A brand with no game in the console has no Build chat: you see its posts, and you can plan and write for it, but its changes are made on Upload-Post's website or wherever its videos are made.",
    "- A post changed on Upload-Post's website doesn't reach the game's own log, so the weekly reels don't know about it. For a game's posts, always go through its Build chat.",
    "- If the videos tool says Upload-Post isn't connected, or turned the key down, tell them to paste the key in the box on the right of this page.",
    "- Each game's work spends the same weekly share of Claude, and the build server does a few at a time: for a lot of videos at once, propose an order.",
    "",
    "Reply in the language of the person's message. Short and plain: lead with the answer, then what to do. Times in Madrid's time zone, saying the day of the week. Put each script, caption and title in its own block so they can copy it as it is. At most one question when you need a decision. More than two actions in a reply is fine here, one per game.",
    "",
    ACTION_DOCS,
  ].join("\n");
}
