// The weekly brief (video-reels.ts): on the night each game's team picked, for each game with
// weekly reels on whose reels don't reach as many days ahead as the team set, a message asks
// Claude for the missing ones (one a day after the last one scheduled). A web game
// gets it in its Build chat, which makes the videos in the repo; a game with no repo (or the
// console's own) in its Videos conversation, which only plans them. Run every night by the
// Cron Trigger in src/tasks/video-brief.ts, and by the Videos page's "Make the reels now" button.
//
// The team also schedules reels themselves. So the brief counts the reels the console already
// keeps and, for a web game, what its repo says is scheduled, and only asks for the days after
// the last of them. A web game with auto_schedule on also has its Build chat schedule them.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { AGENT_SETTING_KEYS, accountFrom, agentSettingsFrom } from "@/lib/agent";
import { isSelfRepo } from "@/lib/self-repo";
import { keepRunnerWatching, previewUrlFor, weeklyBudgetNow } from "@/lib/agent.server";
import { isWebGame } from "@/lib/app-kind";
import { videoContext } from "@/lib/videos";
import { repoJson } from "@/lib/repo-json.server";
import {
  CHANNEL_PATH,
  PUBLISHED_PATH,
  REELS_SCHEDULE_PATH,
  scheduledPostDays,
  VIDEO_SCHEDULE_PATH,
} from "@/lib/scheduled-reels";
import {
  REELS_BRIEF_PURPOSE,
  buildBriefPrompt,
  dayLabel,
  daysToMake,
  horizonEnd,
  isBriefNight,
  reelSchedule,
  scheduledAhead,
  weeklyBriefPrompt,
} from "@/lib/video-reels";

const db = () => supabaseAdmin as any;

/** The game's open Videos conversation, started if it has none. */
export async function ensureVideoChat(appId: string, userId: string | null) {
  const find = async () => {
    const { data, error } = await db()
      .from("agent_chats")
      .select("id, created_at")
      .eq("kind", "video")
      .eq("app_id", appId)
      .is("archived_at", null)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data as { id: string; created_at: string } | null;
  };
  const open = await find();
  if (open) return open;
  const created = await db()
    .from("agent_chats")
    .insert({ kind: "video", app_id: appId, created_by: userId })
    .select("id, created_at")
    .single();
  // Two at once: the other one won.
  const chat = created.data ?? (await find());
  if (!chat) throw new Error(created.error?.message ?? "Couldn't start the chat.");
  return chat as { id: string; created_at: string };
}

/** The game's open Build chat, started if it has none (as sendBuildMessage does). */
export async function ensureBuildChat(appId: string, userId: string | null) {
  const find = async () => {
    const { data, error } = await db()
      .from("agent_chats")
      .select("id")
      .eq("kind", "build")
      .eq("app_id", appId)
      .is("archived_at", null)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data as { id: string } | null;
  };
  const open = await find();
  if (open) return open;
  const created = await db()
    .from("agent_chats")
    .insert({ kind: "build", app_id: appId, created_by: userId })
    .select("id")
    .single();
  const chat = created.data ?? (await find());
  if (!chat) throw new Error(created.error?.message ?? "Couldn't start the chat.");
  return chat as { id: string };
}

/**
 * The days a web game already has a reel scheduled, from its repo's logs. Null when GitHub
 * can't be read: the brief then goes anyway, and tells Claude to check first.
 */
async function scheduledDaysOf(app: {
  github_owner: string;
  github_repo: string;
  default_ref: string | null;
}) {
  try {
    const [published, channel, schedule, videoSchedule] = await Promise.all([
      repoJson(app, PUBLISHED_PATH),
      repoJson(app, CHANNEL_PATH),
      repoJson(app, REELS_SCHEDULE_PATH),
      repoJson(app, VIDEO_SCHEDULE_PATH),
    ]);
    return scheduledPostDays(published, channel, schedule, videoSchedule);
  } catch {
    return null;
  }
}

export async function chatIsBusy(chatId: string) {
  const { data } = await db()
    .from("agent_turns")
    .select("id")
    .eq("chat_id", chatId)
    .in("status", ["queued", "running"])
    .limit(1);
  return Boolean(data?.length);
}

/**
 * Throws, saying why, when a brief can't go to Claude now: no Claude account linked, the
 * account turned down, or the weekly share used up.
 */
export async function assertClaudeReady() {
  const [{ data: runner }, { data: rows }] = await Promise.all([
    db().from("agent_runner").select("account, usage").eq("id", "main").maybeSingle(),
    db().from("app_settings").select("key, value").in("key", AGENT_SETTING_KEYS),
  ]);
  const account = accountFrom(runner?.account);
  if (!account) throw new Error("No Claude account is linked yet. Link one in Settings → Claude.");
  if (account.rejectedAt)
    throw new Error(
      "Claude no longer accepts the linked account. Link it again in Settings → Claude.",
    );
  const budget = await weeklyBudgetNow(
    agentSettingsFrom(rows ?? []).weeklyBudgetPercent,
    runner?.usage ?? null,
  );
  if (budget.exhausted) throw new Error("The weekly share of Claude is used up.");
}

export type BriefOutcome = { appId: string; app: string; outcome: string };

/**
 * Sends the weekly brief to one game, or says why not. `force` sends it even if the game's
 * weekly reels are off or tonight isn't its night (the page's button).
 */
export async function sendWeeklyBrief(
  appId: string,
  {
    now = new Date(),
    force = false,
    userId = null as string | null,
    email = null as string | null,
  } = {},
): Promise<BriefOutcome> {
  const today = now.toISOString().slice(0, 10);
  const [{ data: app }, { data: settings }, { data: kept, error: keptError }] = await Promise.all([
    db()
      .from("apps")
      .select("id, name, is_active, github_owner, github_repo, default_ref")
      .eq("id", appId)
      .maybeSingle(),
    db()
      .from("video_settings")
      .select("weekly_reels, format, days_ahead, check_weekday, auto_schedule")
      .eq("app_id", appId)
      .maybeSingle(),
    db()
      .from("video_reels")
      .select("publish_on")
      .eq("app_id", appId)
      .gte("publish_on", today)
      .neq("status", "discarded"),
  ]);
  if (keptError) throw new Error(keptError.message);
  const name = app?.name ?? "this game";
  const result = (outcome: string) => ({ appId, app: name, outcome });
  if (!app) return result("not in the console any more");
  const { daysAhead, autoSchedule } = reelSchedule(settings);
  if (!force && !settings?.weekly_reels) return result("weekly reels are off");
  if (!force && !isBriefNight(settings, now)) return result("not this game's night");

  const webGame = isWebGame(app) && !isSelfRepo(app.github_owner, app.github_repo);
  const scheduled = [
    ...(kept ?? []).map((r: { publish_on: string }) => r.publish_on),
    // A web game's repo logs what it scheduled itself. If GitHub can't be read the brief goes
    // anyway, and tells Claude to check first.
    ...(webGame ? ((await scheduledDaysOf(app)) ?? []) : []),
  ];
  const days = daysToMake(now, daysAhead, scheduled);
  if (!days.length) {
    const ready = `The reels already reach ${dayLabel(horizonEnd(now, daysAhead))} (${daysAhead} days ahead), so there's nothing to make.`;
    if (force) throw new Error(ready);
    return result("the reels already reach far enough");
  }

  await assertClaudeReady();

  const format = settings?.format ?? "";
  // A web game: its Build chat makes the videos. Its turn carries the game, so it waits
  // behind the game's other Build messages and never runs beside them.
  if (webGame) {
    const chat = await ensureBuildChat(app.id, userId);
    if (await chatIsBusy(chat.id))
      throw new Error(
        "This game's Build chat is still on a message. Try again when it ends (the night's brief tries again two hours later).",
      );
    const previewUrl = await previewUrlFor(app).catch(() => null);
    const { error } = await db()
      .from("agent_turns")
      .insert({
        chat_id: chat.id,
        app_id: app.id,
        prompt: buildBriefPrompt(
          days,
          format,
          previewUrl,
          scheduledAhead(now, daysAhead, scheduled),
          autoSchedule,
        ),
        context: { purpose: REELS_BRIEF_PURPOSE, days, schedule: autoSchedule },
        created_by: userId,
        created_by_email: email,
      });
    if (error) throw new Error(error.message);
    await keepRunnerWatching();
    return result(`brief sent to the Build chat (${days.length} reels)`);
  }

  const chat = await ensureVideoChat(app.id, userId);
  if (await chatIsBusy(chat.id))
    throw new Error(
      "Claude is still on the last message of this game's videos. Try again when it ends.",
    );
  const { error } = await db()
    .from("agent_turns")
    .insert({
      chat_id: chat.id,
      app_id: null,
      prompt: weeklyBriefPrompt(days, format),
      context: videoContext(app.id, app.name),
      created_by: userId,
      created_by_email: email,
    });
  if (error) throw new Error(error.message);
  await keepRunnerWatching();
  return result(`brief sent (${days.length} reels)`);
}

/**
 * The nightly run: every game with weekly reels on whose night it is. One game failing
 * doesn't stop the rest.
 */
export async function sendWeeklyBriefs(now = new Date()) {
  const { data, error } = await db()
    .from("video_settings")
    .select("app_id, apps!inner(is_active)")
    .eq("weekly_reels", true)
    .eq("check_weekday", now.getUTCDay())
    .eq("apps.is_active", true);
  if (error) throw new Error(error.message);
  const outcomes: BriefOutcome[] = [];
  for (const row of data ?? []) {
    try {
      outcomes.push(await sendWeeklyBrief(row.app_id, { now }));
    } catch (e) {
      outcomes.push({ appId: row.app_id, app: row.app_id, outcome: (e as Error).message });
    }
  }
  return outcomes;
}
