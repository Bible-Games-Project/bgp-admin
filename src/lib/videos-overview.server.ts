// Reads every brand's reels from Upload-Post (videos-overview.ts), for the Videos page's "All"
// view and Claude's `videos` tool. Three calls to Upload-Post each time; nothing is kept.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { totalViews, type NetworkMetrics } from "@/lib/reel-metrics";
import { KeyRejected, readUploadPostKey, uploadPost } from "@/lib/reel-metrics.server";
import {
  HISTORY_LINES,
  videosOverview,
  type KnownJob,
  type VideosOverview,
} from "@/lib/videos-overview";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => supabaseAdmin as any;

/** The jobs the console keeps metrics for, with their game and views. */
async function knownJobs(): Promise<KnownJob[]> {
  const { data, error } = await db()
    .from("video_reel_metrics")
    .select("job_id, platforms, apps(id, name)")
    .order("fetched_at", { ascending: false })
    .limit(1000);
  if (error) throw new Error(error.message);
  return (data ?? [])
    .filter((row: { apps: unknown }) => row.apps)
    .map(
      (row: {
        job_id: string;
        platforms: Record<string, NetworkMetrics> | null;
        apps: { id: string; name: string };
      }) => ({
        job: row.job_id,
        game: { id: row.apps.id, name: row.apps.name },
        views: Object.keys(row.platforms ?? {}).length ? totalViews(row.platforms!) : null,
      }),
    );
}

export async function loadVideosOverview(now = new Date()): Promise<VideosOverview> {
  const account = await readUploadPostKey();
  const empty = { brands: [], pending: [], pendingTotal: 0, published: [], problems: [] };
  if (!account) return { connected: false, rejected: false, last4: null, ...empty };
  const key = account.api_key;
  const [jobs, users, schedule, history] = await Promise.allSettled([
    knownJobs(),
    uploadPost(key, "/users"),
    uploadPost(key, `/schedule?from=${encodeURIComponent(now.toISOString())}`),
    uploadPost(key, `/history?limit=${HISTORY_LINES}`),
  ]);
  // One refusal alone may be that call's; all three, the key's.
  const refused = (r: PromiseSettledResult<unknown>) =>
    r.status === "rejected" && r.reason instanceof KeyRejected;
  if ([users, schedule, history].every(refused))
    return { connected: true, rejected: true, last4: account.last4, ...empty };
  const problems: string[] = [];
  const answer = (result: PromiseSettledResult<unknown>, what: string) => {
    if (result.status === "fulfilled" && result.value !== null) return result.value;
    problems.push(`Upload-Post didn't give ${what}. It's asked again in a few minutes.`);
    return undefined;
  };
  return {
    connected: true,
    rejected: false,
    last4: account.last4,
    ...videosOverview({
      users: answer(users, "the brands and their networks"),
      schedule: answer(schedule, "the posts still to come out"),
      history: answer(history, "the posts already out"),
      // Without them the page only misses which game each brand is.
      jobs: jobs.status === "fulfilled" ? jobs.value : [],
      now,
    }),
    problems,
  };
}
