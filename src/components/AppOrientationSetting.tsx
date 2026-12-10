import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { getScreenOrientation, setScreenOrientation } from "@/lib/screen-orientation.functions";
import { ORIENTATION_LABELS, type ScreenOrientation } from "@/lib/screen-orientation";

const CHOICES: ScreenOrientation[] = ["landscape", "portrait", "any"];

/** Branding tab: which way players can hold the game's phone app. */
export function AppOrientationSetting({ appId }: { appId: string }) {
  const qc = useQueryClient();
  const getFn = useServerFn(getScreenOrientation);
  const setFn = useServerFn(setScreenOrientation);
  const key = ["app-orientation", appId];

  const q = useQuery({ queryKey: key, queryFn: () => getFn({ data: { appId } }) });
  const m = useMutation({
    mutationFn: (orientation: ScreenOrientation) => setFn({ data: { appId, orientation } }),
    onSuccess: (r) => {
      toast.success(
        r.changed === 0
          ? `Already ${ORIENTATION_LABELS[r.orientation].toLowerCase()}.`
          : `Saved: ${ORIENTATION_LABELS[r.orientation].toLowerCase()}. Players get it with the next app update (Deploy tab).`,
        { duration: 8000 },
      );
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save the orientation"),
  });

  if (q.isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" /> Reading the app's settings…
      </div>
    );
  }
  if (q.error) return <p className="text-sm text-destructive">{(q.error as Error).message}</p>;
  if (!q.data || q.data.orientation === null) {
    return (
      <p className="text-sm text-muted-foreground">
        This game isn't set up as a phone app yet. Once it is (Setup tab), you can choose here.
      </p>
    );
  }

  const current = q.data.orientation;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {CHOICES.map((o) => (
          <Button
            key={o}
            variant={current === o ? "default" : "outline"}
            disabled={m.isPending}
            onClick={() => current !== o && m.mutate(o)}
          >
            {m.isPending && m.variables === o && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
            {ORIENTATION_LABELS[o]}
          </Button>
        ))}
      </div>
      {current === "mixed" && (
        <p className="text-sm text-amber-600">
          iOS and Android are set differently right now. Choose one to set both the same.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Players get the change with the next app update from the Deploy tab. In a web browser the
        screen can&apos;t be locked, so the web version keeps its &quot;rotate your device&quot;
        notice.
      </p>
    </div>
  );
}
