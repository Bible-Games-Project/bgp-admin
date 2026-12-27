import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, RefreshCw, Send, TriangleAlert } from "lucide-react";
import { MetricsBar } from "@/components/videos/ScheduledReels";
import { Button } from "@/components/ui/button";
import { shortNumber } from "@/lib/reel-metrics";
import { networkName, postTimeLabel } from "@/lib/scheduled-reels";
import { brandName, type Brand, type BrandPost, type PublishedPost } from "@/lib/videos-overview";
import { getVideosOverview } from "@/lib/videos.functions";
import { cn } from "@/lib/utils";

// Every brand's posts, in the side bar of the Videos page's "All" view (videos-overview.ts):
// the brands with their networks and how far their posts reach, then what is still to come out
// and what already went out, of all of them or of the brand picked. Read from Upload-Post with
// the key the team pasted. Only to look at: changes go through the conversation.

const TIME_ZONE = "Europe/Madrid";
const day = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: TIME_ZONE }).format(
    new Date(iso),
  );

export function AllReels() {
  const getFn = useServerFn(getVideosOverview);
  const q = useQuery({
    queryKey: ["videos-overview"],
    queryFn: () => getFn(),
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
  });
  const [tab, setTab] = useState<"pending" | "published">("pending");
  const [picked, setPicked] = useState<string | null>(null);
  const data = q.data;
  const brand = data?.brands.some((b) => b.profile === picked) ? picked : null;
  const mine = <T extends BrandPost>(posts: T[]) =>
    brand ? posts.filter((p) => p.profile === brand) : posts;
  const pending = mine(data?.pending ?? []);
  const published = mine(data?.published ?? []);
  const pendingCount = brand
    ? (data?.brands.find((b) => b.profile === brand)?.pending ?? 0)
    : (data?.pendingTotal ?? 0);

  return (
    <aside className="rounded-xl border border-border bg-background flex flex-col min-h-0 max-h-[720px] lg:max-h-[calc(100dvh-2rem)] lg:w-80 xl:w-96 shrink-0 lg:sticky lg:top-4">
      <div className="px-4 pt-4 pb-3 space-y-2 border-b border-border">
        <div className="flex items-center gap-2">
          <Send className="h-4 w-4 text-primary" />
          <h2 className="font-display font-semibold flex-1">All the brands</h2>
          {data?.connected && !data.rejected && (
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              title="Read Upload-Post again"
              disabled={q.isFetching}
              onClick={() => q.refetch()}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", q.isFetching && "animate-spin")} />
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          What each brand has at Upload-Post, whoever scheduled it. To change something, ask Claude
          in the conversation.
        </p>
      </div>

      {!data ? (
        <div className="p-4">
          {q.error ? (
            <p className="text-sm text-destructive">{(q.error as Error).message}</p>
          ) : (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          )}
        </div>
      ) : !data.connected || data.rejected ? (
        <div className="p-3">
          <MetricsBar
            appId={null}
            metrics={data}
            title="See every brand here"
            about="Every brand's posts, the ones still to come out and the ones already out, with their views."
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 space-y-3">
          {data.problems.map((problem) => (
            <p key={problem} className="text-xs flex gap-1.5">
              <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              {problem}
            </p>
          ))}
          <div className="space-y-1.5">
            {data.brands.map((b) => (
              <BrandRow
                key={b.profile}
                brand={b}
                scheduleKnown={!data.problems.some((p) => p.includes("still to come out"))}
                picked={b.profile === brand}
                onPick={() => setPicked(b.profile === brand ? null : b.profile)}
              />
            ))}
          </div>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
            {(["pending", "published"] as const).map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={tab === t}
                onClick={() => setTab(t)}
                className={cn(
                  "rounded-md h-8 px-1 text-sm",
                  tab === t
                    ? "bg-background font-medium shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t === "pending" ? `Pending (${pendingCount})` : "Published"}
              </button>
            ))}
          </div>
          {tab === "pending" ? (
            pending.length ? (
              <ul className="space-y-1.5">
                {pending.map((post) => (
                  <PostRow key={post.key} post={post} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing scheduled from now on.</p>
            )
          ) : published.length ? (
            <>
              <p className="text-xs text-muted-foreground">
                The latest ones of all the brands together. A game's page has all of its own.
              </p>
              <ul className="space-y-1.5">
                {published.map((post) => (
                  <PostRow key={post.key} post={post} out={post} />
                ))}
              </ul>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Nothing among the latest posts.</p>
          )}
        </div>
      )}
    </aside>
  );
}

function BrandRow({
  brand,
  scheduleKnown,
  picked,
  onPick,
}: {
  brand: Brand;
  /** False when Upload-Post didn't give the scheduled posts: no "nothing scheduled" then. */
  scheduleKnown: boolean;
  picked: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={picked}
      onClick={onPick}
      title={picked ? "Show every brand" : "Show only this brand"}
      className={cn(
        "w-full text-left rounded-lg border px-3 py-2 space-y-0.5",
        picked ? "border-primary bg-primary/5" : "border-border hover:bg-muted",
      )}
    >
      <span className="flex items-baseline gap-2">
        <span className="text-sm font-medium truncate flex-1">{brandName(brand.profile)}</span>
        {scheduleKnown && (
          <span
            className={cn(
              "text-xs shrink-0",
              brand.pending ? "text-muted-foreground" : "text-amber-600 dark:text-amber-400",
            )}
          >
            {brand.pending && brand.lastAt
              ? `${brand.pending} until ${day(brand.lastAt)}`
              : "nothing scheduled"}
          </span>
        )}
      </span>
      {brand.games.length > 0 && (
        <span className="block text-xs">{brand.games.map((g) => g.name).join(", ")}</span>
      )}
      <span className="block text-xs text-muted-foreground">
        {brand.networks.length ? brand.networks.map(networkName).join(", ") : "No networks listed"}
      </span>
      {brand.reconnect.length > 0 && (
        <span className="text-xs text-destructive flex gap-1">
          <TriangleAlert className="h-3 w-3 shrink-0 mt-0.5" />
          Connect {brand.reconnect.map(networkName).join(" and ")} again on Upload-Post's website.
        </span>
      )}
    </button>
  );
}

function PostRow({ post, out }: { post: BrandPost; out?: PublishedPost }) {
  return (
    <li className="rounded-lg border border-border px-3 py-2 space-y-0.5">
      <p className="text-sm font-medium leading-snug line-clamp-2">{post.title}</p>
      <p className="text-xs text-muted-foreground">
        {postTimeLabel(post.at, TIME_ZONE)}
        {out && out.views !== null ? ` · ${shortNumber(out.views)} views` : ""}
      </p>
      <p className="text-xs text-muted-foreground">
        {post.game ? (
          <Link
            to="/videos"
            search={{ app: post.game.id }}
            className="text-foreground hover:underline"
          >
            {post.game.name}
          </Link>
        ) : (
          <span className="text-foreground">{brandName(post.profile)}</span>
        )}
        {post.platforms.map((platform) => {
          const url = out?.links.find((l) => l.platform === platform)?.url;
          return (
            <span key={platform}>
              {" · "}
              {url ? (
                <a href={url} target="_blank" rel="noreferrer" className="hover:underline">
                  {networkName(platform)}
                </a>
              ) : (
                networkName(platform)
              )}
            </span>
          );
        })}
      </p>
      {out?.failed.map((f) => (
        <p key={f.platform} className="text-xs text-destructive flex gap-1">
          <TriangleAlert className="h-3 w-3 shrink-0 mt-0.5" />
          <span className="min-w-0 break-words">
            {networkName(f.platform)} failed: {f.error}
          </span>
        </p>
      ))}
    </li>
  );
}
