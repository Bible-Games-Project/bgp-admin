import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  CalendarClock,
  ChevronDown,
  Copy,
  ExternalLink,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  DEFAULT_CHECK_WEEKDAY,
  DEFAULT_DAYS_AHEAD,
  MAX_DAYS_AHEAD,
  MAX_FORMAT_CHARS,
  MIN_DAYS_AHEAD,
  WEEKDAYS,
  briefLabel,
  dayLabel,
} from "@/lib/video-reels";
import {
  getVideoReels,
  makeReelsNow,
  saveVideoSettings,
  setReelStatus,
  type VideoReel,
} from "@/lib/videos.functions";
import { cn } from "@/lib/utils";

// The weekly reels of one game on the Videos page (src/lib/video-reels.ts): whether Claude
// makes them (a web game's Build chat records the videos; other games get a plan), how many
// days ahead they're kept ready and the night that's checked, the format it follows, and the
// reels, with their videos, to review.

// The week as people here count it: from Monday (getUTCDay numbers, 0 is Sunday).
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function WeeklyReels({ appId, appName }: { appId: string; appName: string }) {
  const qc = useQueryClient();
  const getFn = useServerFn(getVideoReels);
  const saveFn = useServerFn(saveVideoSettings);
  const statusFn = useServerFn(setReelStatus);
  const planFn = useServerFn(makeReelsNow);
  const key = ["video-reels", appId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => getFn({ data: { appId } }),
    refetchInterval: 20_000,
  });

  const [weeklyReels, setWeeklyReels] = useState(false);
  const [format, setFormat] = useState("");
  const [daysAhead, setDaysAhead] = useState(String(DEFAULT_DAYS_AHEAD));
  const [checkWeekday, setCheckWeekday] = useState(DEFAULT_CHECK_WEEKDAY);
  const [autoSchedule, setAutoSchedule] = useState(false);
  const loaded = q.data?.settings;
  useEffect(() => {
    if (!loaded) return;
    setWeeklyReels(loaded.weeklyReels);
    setFormat(loaded.format);
    setDaysAhead(String(loaded.daysAhead));
    setCheckWeekday(loaded.checkWeekday);
    setAutoSchedule(loaded.autoSchedule);
  }, [
    loaded?.weeklyReels,
    loaded?.format,
    loaded?.daysAhead,
    loaded?.checkWeekday,
    loaded?.autoSchedule,
  ]);
  const days = Number(daysAhead);
  const daysValid = Number.isInteger(days) && days >= MIN_DAYS_AHEAD && days <= MAX_DAYS_AHEAD;
  const changed =
    loaded &&
    (loaded.weeklyReels !== weeklyReels ||
      loaded.format !== format.trim() ||
      loaded.daysAhead !== days ||
      loaded.checkWeekday !== checkWeekday ||
      loaded.autoSchedule !== autoSchedule);
  const when = briefLabel(checkWeekday);
  // What the description says: the saved settings, not the ones still being edited.
  const savedWhen = briefLabel(loaded?.checkWeekday ?? DEFAULT_CHECK_WEEKDAY);

  const save = useMutation({
    mutationFn: () =>
      saveFn({
        data: { appId, weeklyReels, format, daysAhead: days, checkWeekday, autoSchedule },
      }),
    onSuccess: () => {
      toast.success(
        weeklyReels
          ? `Saved. ${when.replace(/^./, (c) => c.toUpperCase())}, Claude will ${inBuild ? "make" : "plan"} the reels ${appName} needs for the next ${days} days${inBuild && autoSchedule ? " and schedule them" : ""}.`
          : "Saved.",
      );
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const plan = useMutation({
    mutationFn: () => planFn({ data: { appId } }),
    onSuccess: () => {
      toast.success(
        inBuild
          ? `Sent to ${appName}'s Build chat, above. Claude is making the videos for the next ${loaded?.daysAhead ?? days} days${loaded?.autoSchedule ? " and scheduling them" : ""}; they'll show here when it ends.`
          : `Sent. Claude is planning the reels for the next ${loaded?.daysAhead ?? days} days in the conversation above.`,
        { duration: 8_000 },
      );
      qc.invalidateQueries({ queryKey: ["video-chat", appId] });
      qc.invalidateQueries({ queryKey: ["build-chat", appId] });
    },
    onError: (e: Error) => toast.error(e.message, { duration: 10_000 }),
  });
  const setStatus = useMutation({
    mutationFn: (v: { id: string; status: "planned" | "discarded" }) => statusFn({ data: v }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e: Error) => toast.error(e.message),
  });

  const inBuild = Boolean(q.data?.inBuildChat);
  const reels = q.data?.reels ?? [];
  const weeks = [...new Set(reels.map((r) => r.week_of))];

  return (
    <div className="rounded-xl border border-border bg-background p-4 space-y-4">
      <div className="flex items-start gap-3">
        <CalendarClock className="h-5 w-5 text-primary mt-0.5" />
        <div className="flex-1 min-w-0">
          <h2 className="font-display font-semibold">Weekly reels</h2>
          <p className="text-sm text-muted-foreground">
            {inBuild ? (
              <>
                {savedWhen.replace(/^./, (c) => c.toUpperCase())}, {appName}'s Build chat checks how
                far ahead its reels go and makes the ones missing to keep them ready for the next{" "}
                {loaded?.daysAhead ?? DEFAULT_DAYS_AHEAD} days, one a day after the last one
                scheduled, in your format: it records the game and adds the text, the voice and the
                music, with the game's own tools.{" "}
                {loaded?.autoSchedule
                  ? "Then it schedules each one for its day, the way the game already schedules its posts, without asking you. The videos also show here. To drop or change one that's scheduled, tell the Build chat."
                  : "The videos show here for you to review. Nothing is posted or scheduled anywhere."}{" "}
                The reels you scheduled yourself are left alone: you set the pace.
              </>
            ) : (
              <>
                {savedWhen.replace(/^./, (c) => c.toUpperCase())}, Claude plans the reels missing to
                keep them ready for the next {loaded?.daysAhead ?? DEFAULT_DAYS_AHEAD} days, one a
                day, in your format. You review them here. This game has no repo in the console, so
                Claude writes the reels but doesn't record them.
              </>
            )}
          </p>
        </div>
      </div>

      {q.isLoading ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      ) : q.error ? (
        <p className="text-sm text-destructive">{(q.error as Error).message}</p>
      ) : (
        <>
          <label className="flex items-center gap-3 text-sm">
            <Switch checked={weeklyReels} onCheckedChange={setWeeklyReels} />
            {inBuild ? "Make" : "Plan"} {appName}'s reels on their own
          </label>
          {inBuild && (
            <label className="flex items-center gap-3 text-sm">
              <Switch checked={autoSchedule} onCheckedChange={setAutoSchedule} />
              Schedule them too, one for each day, without asking me
            </label>
          )}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Keep reels ready for the next</span>
            <Input
              type="number"
              inputMode="numeric"
              min={MIN_DAYS_AHEAD}
              max={MAX_DAYS_AHEAD}
              value={daysAhead}
              onChange={(e) => setDaysAhead(e.target.value)}
              aria-label="Days ahead"
              aria-invalid={!daysValid}
              className={cn("h-8 w-16", !daysValid && "border-destructive")}
            />
            <span>days, checking</span>
            <Select value={String(checkWeekday)} onValueChange={(v) => setCheckWeekday(Number(v))}>
              <SelectTrigger className="h-8 w-[170px]" aria-label="Night of the week">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WEEK_ORDER.map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {briefLabel(d)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!daysValid && (
            <p className="text-xs text-destructive">
              Between {MIN_DAYS_AHEAD} and {MAX_DAYS_AHEAD} days.
            </p>
          )}
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Reel format</p>
            <Textarea
              value={format}
              onChange={(e) => setFormat(e.target.value)}
              maxLength={MAX_FORMAT_CHARS}
              rows={4}
              placeholder="For example: 20–30 seconds, vertical. A hook in the first 2 seconds, gameplay with big text on screen, a voice-over in Spanish, and a call to download at the end."
              className="text-sm"
            />
            <p className="text-xs text-muted-foreground">
              Leave it empty to use the format you agreed with Claude in the conversation above.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={!changed || !daysValid || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              disabled={plan.isPending}
              onClick={() => plan.mutate()}
              title={
                inBuild
                  ? `Send the brief to the Build chat now, without waiting for ${WEEKDAYS[loaded?.checkWeekday ?? DEFAULT_CHECK_WEEKDAY]}`
                  : `Ask Claude for the missing reels now, without waiting for ${WEEKDAYS[loaded?.checkWeekday ?? DEFAULT_CHECK_WEEKDAY]}`
              }
            >
              {plan.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {inBuild ? "Make the reels now" : "Plan the reels now"}
            </Button>
          </div>

          {weeks.length === 0 ? (
            <p className="text-sm text-muted-foreground border-t border-border pt-3">
              No reels planned yet.{" "}
              {weeklyReels
                ? `They'll show here after ${briefLabel(loaded?.checkWeekday ?? DEFAULT_CHECK_WEEKDAY).replace("every ", "")}.`
                : `Turn on the weekly reels, or press “${inBuild ? "Make" : "Plan"} the reels now”.`}
            </p>
          ) : (
            weeks.map((week) => (
              <div key={week} className="border-t border-border pt-3 space-y-2">
                <p className="label-mono">week of {dayLabel(week)}</p>
                {reels
                  .filter((r) => r.week_of === week)
                  .map((reel) => (
                    <ReelCard
                      key={reel.id}
                      reel={reel}
                      busy={setStatus.isPending}
                      onStatus={(status) => setStatus.mutate({ id: reel.id, status })}
                    />
                  ))}
              </div>
            ))
          )}
        </>
      )}
    </div>
  );
}

function copy(text: string, what: string) {
  navigator.clipboard
    .writeText(text)
    .then(() => toast.success(`${what} copied.`))
    .catch(() => toast.error("Couldn't copy. Select the text and copy it."));
}

function ReelCard({
  reel,
  busy,
  onStatus,
}: {
  reel: VideoReel;
  busy: boolean;
  onStatus: (status: "planned" | "discarded") => void;
}) {
  const discarded = reel.status === "discarded";
  const post = [reel.caption, reel.hashtags.join(" ")].filter(Boolean).join("\n\n");
  return (
    <Collapsible className={cn("rounded-lg border border-border", discarded && "opacity-60")}>
      <div className="flex items-center gap-2 px-3 py-2">
        <CollapsibleTrigger className="flex-1 min-w-0 text-left flex items-center gap-2 group">
          <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-data-[state=closed]:-rotate-90" />
          <span className="text-xs text-muted-foreground shrink-0 w-28">
            {dayLabel(reel.publish_on)}
          </span>
          <span className={cn("text-sm font-medium truncate", discarded && "line-through")}>
            {reel.title}
          </span>
          {reel.video_url && <span className="text-xs text-primary shrink-0">video</span>}
        </CollapsibleTrigger>
        {reel.video_url && (
          <Button
            asChild
            size="icon"
            variant="ghost"
            className="h-8 w-8 shrink-0"
            title="Open the video"
          >
            <a href={reel.video_url} target="_blank" rel="noreferrer">
              <ExternalLink className="h-4 w-4" />
            </a>
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          className="h-8 w-8 shrink-0"
          disabled={busy}
          title={discarded ? "Bring it back" : "Discard this reel"}
          onClick={() => onStatus(discarded ? "planned" : "discarded")}
        >
          {discarded ? <RotateCcw className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
        </Button>
      </div>
      <CollapsibleContent className="px-3 pb-3 space-y-3 text-sm">
        {reel.video_url && (
          <video
            src={reel.video_url}
            controls
            playsInline
            preload="metadata"
            className="max-h-96 rounded-md bg-black"
          />
        )}
        {reel.hook && <Field label="Hook" text={reel.hook} />}
        {reel.script && <Field label="Script" text={reel.script} />}
        {reel.voiceover && <Field label="Voice-over" text={reel.voiceover} copyable />}
        {post && <Field label="Caption and hashtags" text={post} copyable />}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Field({ label, text, copyable }: { label: string; text: string; copyable?: boolean }) {
  return (
    <div>
      <div className="flex items-center gap-1">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        {copyable && (
          <Button
            size="icon"
            variant="ghost"
            className="h-6 w-6"
            title={`Copy the ${label.toLowerCase()}`}
            onClick={() => copy(text, label)}
          >
            <Copy className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      <p className="whitespace-pre-wrap">{text}</p>
    </div>
  );
}
