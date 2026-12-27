// Reads a game's reels from its repo's logs (scheduled-reels.ts), for the Videos page and
// Claude's `game_reels` tool. Up to six GitHub reads, plus finding the preview's address.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { previewUrlFor } from "@/lib/agent.server";
import { isWebGame } from "@/lib/app-kind";
import type { GameReelMetrics } from "@/lib/reel-metrics";
import { metricsOfApp } from "@/lib/reel-metrics.server";
import { repoJson } from "@/lib/repo-json.server";
import {
  CHANNEL_PATH,
  PUBLISHED_PATH,
  REELS_SCHEDULE_PATH,
  SHORTS_PATH,
  VIDEO_CONFIG_PATH,
  VIDEO_SCHEDULE_PATH,
  scheduledReels,
} from "@/lib/scheduled-reels";
import { isSelfRepo } from "@/lib/self-repo";

export async function loadScheduledReels(appId: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: app, error } = await (supabaseAdmin as any)
    .from("apps")
    .select("id, github_owner, github_repo, default_ref")
    .eq("id", appId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!app || !isWebGame(app) || isSelfRepo(app.github_owner, app.github_repo))
    return { hasRepo: false as const };
  const [
    published,
    channel,
    shorts,
    reelsSchedule,
    videoSchedule,
    videoConfig,
    previewUrl,
    metrics,
  ] = await Promise.all([
    repoJson(app, PUBLISHED_PATH),
    repoJson(app, CHANNEL_PATH),
    repoJson(app, SHORTS_PATH),
    repoJson(app, REELS_SCHEDULE_PATH).catch(() => undefined),
    repoJson(app, VIDEO_SCHEDULE_PATH).catch(() => undefined),
    repoJson(app, VIDEO_CONFIG_PATH).catch(() => undefined),
    previewUrlFor(app).catch(() => null),
    // The reels show even when their numbers can't be read.
    metricsOfApp(app.id).catch(
      (): GameReelMetrics => ({
        connected: false,
        last4: null,
        rejected: false,
        byJob: {},
      }),
    ),
  ]);
  return {
    hasRepo: true as const,
    hasLog: published !== undefined || reelsSchedule !== undefined || videoSchedule !== undefined,
    metrics,
    ...scheduledReels(published, channel, previewUrl, new Date(), shorts, reelsSchedule, {
      schedule: videoSchedule,
      config: videoConfig,
    }),
  };
}
