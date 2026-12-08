import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  ChevronDown,
  ExternalLink,
  GitBranch,
  Loader2,
  RefreshCw,
  Rocket,
  TriangleAlert,
} from "lucide-react";
import type { RunTarget } from "@/lib/deploy-run-target";
import {
  getRunTarget,
  listRepoRuns,
  triggerDeploy,
  getRepoMarketingVersion,
  getCommitsAheadOfLatestTag,
} from "@/lib/deploy.functions";
import { cancelOpenReviewSubmission, getAppStoreVersionState } from "@/lib/appstore.functions";
import {
  checkAndroidDemoKeystoreSecrets,
  checkAndroidKeystoreSecrets,
  checkIosSecrets,
} from "@/lib/capacitor.functions";
import { appOutputs } from "@/lib/app-outputs";
import { findSteamUploadApp } from "@/lib/steam-upload.functions";
import { SteamUploadPanel } from "@/components/SteamUploadPanel";
import { DEFAULT_RELEASE_NOTES } from "@/lib/release-notes";
import { RunFailure } from "@/components/RunFailure";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";

// App Store Connect states are SHOUTED_CONSTANTS; nobody should have to read those.
function humanState(state: string): string {
  return state.toLowerCase().replace(/_/g, " ");
}

// The four rejection states mean genuinely different things, and the difference decides
// whether there is anything to fix at all — "developer rejected" is someone on our side
// pulling the submission, not Apple refusing it.
function rejectionNotice(state: string, versionString: string): string | null {
  switch (state) {
    case "REJECTED":
      return `Apple rejected version ${versionString} after review. Read why before sending it again — the same problem gets the same answer.`;
    case "METADATA_REJECTED":
      return `Apple rejected version ${versionString} over its store listing, not the build itself. Fix what they flagged; a fresh build is not what is missing.`;
    case "DEVELOPER_REJECTED":
      return `Version ${versionString} was pulled out of review from your side, not rejected by Apple. If that was deliberate and already dealt with, this release is fine to send.`;
    case "INVALID_BINARY":
      return `Apple found the build attached to version ${versionString} invalid. This release uploads a new one, which is usually what fixes it.`;
    default:
      return null;
  }
}

function StatusDot({ status, conclusion }: { status: string; conclusion: string | null }) {
  let color = "bg-muted-foreground";
  let label = status;
  if (status === "completed") {
    if (conclusion === "success") {
      color = "bg-[oklch(0.68_0.14_145)]";
      label = "success";
    } else if (conclusion === "failure") {
      color = "bg-destructive";
      label = "failure";
    } else if (conclusion === "cancelled") {
      color = "bg-muted-foreground";
      label = "cancelled";
    } else {
      label = conclusion ?? "completed";
    }
  } else if (status === "in_progress" || status === "queued") {
    color = "bg-primary animate-pulse";
  }
  return (
    <div className="flex items-center gap-2">
      <span className={`h-1.5 w-1.5 rounded-full ${color}`} />
      <span className="text-xs text-muted-foreground font-mono">{label}</span>
    </div>
  );
}

function formatTime(iso: string) {
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return `${Math.floor(diff)}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return d.toLocaleDateString();
}

// Why a platform box is off. Worded as a condition on purpose: for a repo that ships to
// one store only, setting up the other platform is the wrong fix.
function PlatformOffNote({
  appId,
  platform,
  missing,
  step,
  store,
  checkError,
  checking,
  onCheckAgain,
}: {
  appId: string;
  platform: string;
  missing: string;
  step: string;
  store: string;
  checkError: string | null;
  checking: boolean;
  onCheckAgain: () => void;
}) {
  if (checkError !== null) {
    return (
      <p className="flex items-start gap-1.5 text-foreground">
        <TriangleAlert className="h-3.5 w-3.5 mt-px shrink-0 text-amber-500" />
        <span>
          {platform} is off because the console could not check whether this app is set up for{" "}
          {store} ({checkError}).{" "}
          <button
            type="button"
            onClick={onCheckAgain}
            disabled={checking}
            className="underline underline-offset-2 disabled:no-underline"
          >
            {checking ? "Checking…" : "Check again"}
          </button>
        </span>
      </p>
    );
  }
  return (
    <p>
      {platform} is off because this app has no {missing} set up. If it should ship on {store}, set
      that up first in{" "}
      <Link
        to="/apps/$id"
        params={{ id: appId }}
        search={{ tab: "setup" }}
        className="text-foreground underline underline-offset-2"
      >
        Setup → {step}
      </Link>
      .
    </p>
  );
}

function DeployPanel({
  appId,
  defaultRef,
  currentVersion,
  githubOwner,
  githubRepo,
}: {
  appId: string;
  defaultRef: string;
  currentVersion: string | null;
  githubOwner: string;
  githubRepo: string;
}) {
  const qc = useQueryClient();
  const deployFn = useServerFn(triggerDeploy);
  const fetchRepoVersion = useServerFn(getRepoMarketingVersion);
  const [ref, setRef] = useState(defaultRef);
  const parseVersion = (v: string | null | undefined): [string, string] => {
    if (!v) return ["0", "0"];
    const parts = v.split(".");
    return [parts[0] ?? "0", parts[1] ?? "0"];
  };
  const [initMajor, initMinor] = parseVersion(currentVersion);
  const [major, setMajor] = useState(initMajor);
  const [minor, setMinor] = useState(initMinor);
  // Once the number has been typed by hand, nothing may overwrite it.
  const [versionTouched, setVersionTouched] = useState(false);
  const marketingVersion = `${major || "0"}.${minor || "0"}`;
  // A repo that ships to one store only fails the other platform's job on every deploy,
  // and that red run reads as a broken release. The Setup tab already checks each repo
  // for its signing secrets, and a platform can only be ticked once that check confirms
  // them: without them its job can only fail. A check that errors keeps the box off too,
  // with a way to run it again, because a silently ticked box is how a one-store repo
  // ended up shipping both.
  const checkIosFn = useServerFn(checkIosSecrets);
  const checkKeystoreFn = useServerFn(checkAndroidKeystoreSecrets);
  const iosSecretsQ = useQuery({
    queryKey: ["ios-secrets", appId],
    queryFn: () => checkIosFn({ data: { appId } }),
    staleTime: 60_000,
  });
  const keystoreQ = useQuery({
    queryKey: ["android-keystore-secrets", appId],
    queryFn: () => checkKeystoreFn({ data: { appId } }),
    staleTime: 60_000,
  });
  // A game that also ships a free Android demo from this repo (app-outputs.ts) gets a
  // third box. It has its own upload key, so it is checked on its own.
  const outputs = appOutputs({ github_owner: githubOwner, github_repo: githubRepo });
  const hasDemo = Boolean(outputs.androidDemo);
  const checkDemoFn = useServerFn(checkAndroidDemoKeystoreSecrets);
  const demoQ = useQuery({
    queryKey: ["android-demo-secrets", appId],
    queryFn: () => checkDemoFn({ data: { appId } }),
    staleTime: 60_000,
    enabled: hasDemo,
  });
  const iosReady = iosSecretsQ.data?.configured === true;
  const androidReady = keystoreQ.data?.configured === true;
  const demoReady = hasDemo && demoQ.data?.configured === true;
  // null until ticked or unticked by hand; until then a ready platform starts ticked.
  const [iosChoice, setIosChoice] = useState<boolean | null>(null);
  const [androidChoice, setAndroidChoice] = useState<boolean | null>(null);
  const [demoChoice, setDemoChoice] = useState<boolean | null>(null);
  const deployIos = iosReady && (iosChoice ?? true);
  const deployAndroid = androidReady && (androidChoice ?? true);
  const deployDemo = demoReady && (demoChoice ?? true);
  // Deploying while one check is still out could leave off a platform that is about to
  // turn out ready. A failed check is no longer pending, so this never sticks.
  const platformsPending =
    iosSecretsQ.isPending || keystoreQ.isPending || (hasDemo && demoQ.isPending);
  const chosenPlatforms = [
    ...(deployIos ? ["iOS"] : []),
    ...(deployAndroid ? ["Android"] : []),
    ...(deployDemo ? ["Android demo"] : []),
  ];
  // Only a deploy.yml with the demo job takes this input; any other refuses the run.
  const demoInput = hasDemo ? { deploy_android_demo: deployDemo } : {};
  const [prodDialogOpen, setProdDialogOpen] = useState(false);
  const [releaseNotes, setReleaseNotes] = useState(DEFAULT_RELEASE_NOTES);
  // Never ship blank notes: an emptied box falls back to the generic text.
  const effectiveReleaseNotes = releaseNotes.trim() || DEFAULT_RELEASE_NOTES;

  useEffect(() => setRef(defaultRef), [defaultRef]);

  const { data: repoVersionData } = useQuery({
    queryKey: ["repoVersion", appId, ref],
    queryFn: () => fetchRepoVersion({ data: { appId, ref } }),
    enabled: !!appId && !!ref,
    staleTime: 60_000,
  });
  const repoVersion = repoVersionData?.version ?? null;

  // Nobody should have to know what number to type: App Store Connect already holds the
  // answer, so read it and prefill. Only queried while the production dialog is open,
  // since it is the only place the number actually matters.
  const fetchAscState = useServerFn(getAppStoreVersionState);
  const { data: ascState, isFetching: ascFetching } = useQuery({
    queryKey: ["appStoreVersionState", appId],
    queryFn: () => fetchAscState({ data: { appId } }),
    enabled: !!appId && prodDialogOpen,
    staleTime: 30_000,
  });

  const ascSuggested = ascState?.suggested;
  useEffect(() => {
    if (!ascSuggested || versionTouched) return;
    setMajor(ascSuggested.major);
    setMinor(ascSuggested.minor);
  }, [ascSuggested, versionTouched]);

  // Apple takes one submission at a time, and refuses a version that is not higher than
  // the one on sale. Both are knowable before building, so refuse here rather than
  // failing twenty minutes into a run.
  const ascRejection =
    deployIos && ascState?.available && !ascState.error && ascState.editable
      ? rejectionNotice(ascState.editable.state, ascState.editable.versionString)
      : null;

  const cancelSubmissionFn = useServerFn(cancelOpenReviewSubmission);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const cancelSubmissionM = useMutation({
    mutationFn: () => cancelSubmissionFn({ data: { appId } }),
    onSuccess: (result) => {
      toast.success(result.message);
      setConfirmingCancel(false);
      qc.invalidateQueries({ queryKey: ["appStoreVersionState", appId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Confirming before the store answers would skip both the blocker checks and the
  // version prefill, so the number typed would be whatever was there before. A failed
  // lookup leaves isFetching false, so the button never sticks disabled.
  const ascPending = deployIos && ascFetching && !ascState;

  const ascBlocker: {
    message: string;
    cancellable?: boolean;
    rejectedSteps?: boolean;
  } | null = (() => {
    if (!deployIos || !ascState?.available || ascState.error) return null;
    const open = ascState.openSubmission;
    if (open?.state === "UNRESOLVED_ISSUES") {
      return {
        message:
          "Apple rejected the last submission and it is still open, holding the one submission slot this app gets. Do not try to force a production release past it — swap the build on the existing submission instead, which answers Apple on the same thread rather than starting the queue over.",
        rejectedSteps: true,
      };
    }
    if (open) {
      return {
        message: `A submission is already ${humanState(open.state)} with Apple, and only one is allowed at a time. Nothing can be edited while Apple has it, so either wait for a verdict or withdraw it to send this one instead.`,
        cancellable: true,
      };
    }
    if (ascState.inFlight) {
      return {
        message: `Version ${ascState.inFlight.versionString} is already with Apple (${humanState(ascState.inFlight.state)}). Wait for it to finish or cancel it in App Store Connect before sending another.`,
      };
    }
    const live = ascState.live;
    if (live) {
      const [liveMajor, liveMinor] = live.versionString.split(".");
      const chosen = Number(major || 0) * 10000 + Number(minor || 0);
      const published = Number(liveMajor || 0) * 10000 + Number(liveMinor || 0);
      if (chosen < published) {
        return {
          message: `Version ${major}.${minor} is below ${live.versionString}, which is already on sale. Apple only accepts higher numbers.`,
        };
      }
    }
    return null;
  })();

  const fetchCommitsAhead = useServerFn(getCommitsAheadOfLatestTag);
  const {
    data: aheadData,
    isFetching: aheadFetching,
    refetch: refetchAhead,
  } = useQuery({
    queryKey: ["commitsAhead", appId, ref],
    queryFn: () => fetchCommitsAhead({ data: { appId, ref } }),
    enabled: !!appId && !!ref,
    staleTime: 60_000,
  });

  useEffect(() => {
    const [maj, min] = parseVersion(currentVersion || repoVersion);
    setMajor(maj);
    setMinor(min);
  }, [currentVersion, repoVersion]);

  const deployM = useMutation({
    mutationFn: () =>
      deployFn({
        data: {
          appId,
          workflowFile: "deploy.yml",
          ref,
          inputs: {
            deploy_ios: deployIos,
            deploy_android: deployAndroid,
            ...demoInput,
            marketing_version: marketingVersion.trim() || undefined,
          },
        },
      }),
    onSuccess: () => {
      const versionStr = marketingVersion.trim() ? ` v${marketingVersion}` : "";
      toast.success(`Deploying ${chosenPlatforms.join(" + ")}${versionStr} on ${ref}`);
      setTimeout(() => qc.invalidateQueries({ queryKey: ["runs", appId] }), 1500);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const prodDeployM = useMutation({
    mutationFn: () =>
      deployFn({
        data: {
          appId,
          workflowFile: "deploy.yml",
          ref,
          inputs: {
            deploy_ios: deployIos,
            deploy_android: deployAndroid,
            ...demoInput,
            marketing_version: marketingVersion.trim() || undefined,
            production: true,
            release_notes: effectiveReleaseNotes,
          },
        },
      }),
    onSuccess: () => {
      const versionStr = marketingVersion.trim() ? ` v${marketingVersion}` : "";
      toast.success(
        `Releasing to production ${chosenPlatforms.join(" + ")}${versionStr} on ${ref}`,
      );
      setProdDialogOpen(false);
      setReleaseNotes(DEFAULT_RELEASE_NOTES);
      setTimeout(() => qc.invalidateQueries({ queryKey: ["runs", appId] }), 1500);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const usingDefaultNotes = !releaseNotes.trim();
  const deployPlay = deployAndroid || deployDemo;
  const storesLabel =
    deployIos && deployPlay ? "both stores" : deployIos ? "the App Store" : "Google Play";
  const actionsDisabled =
    deployM.isPending ||
    prodDeployM.isPending ||
    platformsPending ||
    !ref.trim() ||
    (!deployIos && !deployAndroid && !deployDemo);

  return (
    <section className="mb-10">
      <div className="mb-3">
        <span className="label-mono">deploy</span>
      </div>

      <div className="rounded-md border border-border bg-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-4">
            <label
              className={`flex items-center gap-2 ${iosReady ? "cursor-pointer" : "cursor-not-allowed opacity-50"}`}
            >
              <input
                type="checkbox"
                checked={deployIos}
                disabled={!iosReady}
                onChange={(e) => setIosChoice(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300"
              />
              <span className="text-sm font-medium">iOS</span>
            </label>
            <label
              className={`flex items-center gap-2 ${androidReady ? "cursor-pointer" : "cursor-not-allowed opacity-50"}`}
            >
              <input
                type="checkbox"
                checked={deployAndroid}
                disabled={!androidReady}
                onChange={(e) => setAndroidChoice(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300"
              />
              <span className="text-sm font-medium">Android</span>
            </label>
            {hasDemo && (
              <label
                className={`flex items-center gap-2 ${demoReady ? "cursor-pointer" : "cursor-not-allowed opacity-50"}`}
                title={outputs.androidDemo?.packageName}
              >
                <input
                  type="checkbox"
                  checked={deployDemo}
                  disabled={!demoReady}
                  onChange={(e) => setDemoChoice(e.target.checked)}
                  className="h-4 w-4 rounded border-gray-300"
                />
                <span className="text-sm font-medium">Android demo</span>
              </label>
            )}
          </div>

          {aheadData?.tag ? (
            <a
              href={aheadData.compareUrl ?? `https://github.com/${githubOwner}/${githubRepo}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-mono text-muted-foreground hover:text-foreground transition-colors"
              title={`Compare ${aheadData.tag}...${ref}`}
            >
              <RefreshCw
                className={`h-3 w-3 ${aheadFetching ? "animate-spin" : ""}`}
                onClick={(e) => {
                  e.preventDefault();
                  refetchAhead();
                }}
              />
              {aheadData.ahead === 0 ? (
                <span>
                  up to date with <span className="text-foreground">{aheadData.tag}</span>
                </span>
              ) : (
                <span>
                  <span className="text-foreground font-semibold">{aheadData.ahead}</span> commit
                  {aheadData.ahead === 1 ? "" : "s"} ahead of{" "}
                  <span className="text-foreground">{aheadData.tag}</span>
                </span>
              )}
              <ExternalLink className="h-3 w-3" />
            </a>
          ) : aheadData && !aheadData.tag ? (
            <span className="text-xs font-mono text-muted-foreground">no tags yet</span>
          ) : null}
        </div>

        {platformsPending ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" />
            Checking which stores this app is set up for…
          </p>
        ) : (
          (!iosReady || !androidReady || (hasDemo && !demoReady)) && (
            <div className="space-y-1 text-xs text-muted-foreground">
              {hasDemo && !demoReady && (
                <p>
                  {demoQ.isError ? (
                    <>
                      Couldn&apos;t check the Android demo&apos;s signing key ({demoQ.error.message}
                      ).{" "}
                      <button
                        type="button"
                        className="underline hover:text-foreground"
                        onClick={() => demoQ.refetch()}
                        disabled={demoQ.isFetching}
                      >
                        Check again
                      </button>
                    </>
                  ) : (
                    <>
                      Android demo is off: this game doesn&apos;t have the Google Play signing key
                      of the demo app ({outputs.androidDemo?.packageName}) yet. That&apos;s for the
                      developer: it is added once, and then the box works like the others.
                    </>
                  )}
                </p>
              )}
              {!iosReady && (
                <PlatformOffNote
                  appId={appId}
                  platform="iOS"
                  missing="iOS secrets"
                  step="iOS Secrets"
                  store="the App Store"
                  checkError={iosSecretsQ.isError ? iosSecretsQ.error.message : null}
                  checking={iosSecretsQ.isFetching}
                  onCheckAgain={() => iosSecretsQ.refetch()}
                />
              )}
              {!androidReady && (
                <PlatformOffNote
                  appId={appId}
                  platform="Android"
                  missing="Android keystore"
                  step="Android Keystore"
                  store="Google Play"
                  checkError={keystoreQ.isError ? keystoreQ.error.message : null}
                  checking={keystoreQ.isFetching}
                  onCheckAgain={() => keystoreQ.refetch()}
                />
              )}
            </div>
          )
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 h-9 shrink-0">
            <GitBranch className="h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={ref}
              onChange={(e) => setRef(e.target.value)}
              className="bg-transparent text-sm font-mono w-32 outline-none"
              placeholder="main"
            />
          </div>

          <div
            className="flex items-center gap-1 rounded-md border border-border bg-background px-2.5 h-9"
            title="Marketing version: Major.Minor. The build number is appended automatically by CI (GITHUB_RUN_NUMBER)."
          >
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground mr-1">
              Major
            </span>
            <input
              value={major}
              onChange={(e) => {
                setVersionTouched(true);
                setMajor(e.target.value.replace(/\D/g, ""));
              }}
              className="bg-transparent text-sm font-mono w-8 outline-none text-center"
              placeholder="0"
              inputMode="numeric"
            />
            <span className="text-muted-foreground">.</span>
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground mx-1">
              Minor
            </span>
            <input
              value={minor}
              onChange={(e) => {
                setVersionTouched(true);
                setMinor(e.target.value.replace(/\D/g, ""));
              }}
              className="bg-transparent text-sm font-mono w-8 outline-none text-center"
              placeholder="0"
              inputMode="numeric"
            />
            <span className="text-muted-foreground">.</span>
            <span
              className="text-xs font-mono text-muted-foreground italic"
              title="Auto-incremented by CI on every deploy"
            >
              auto
            </span>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 border-t border-border pt-4">
          <div className="space-y-1.5">
            <Button
              onClick={() => deployM.mutate()}
              disabled={actionsDisabled}
              className="w-full gap-2"
            >
              {deployM.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Rocket className="h-4 w-4" />
              )}
              Deploy to Testing
            </Button>
            <p className="text-[11px] font-mono text-muted-foreground text-center">
              Play internal track · TestFlight
            </p>
          </div>

          <div className="space-y-1.5">
            <Button
              variant="destructive"
              onClick={() => setProdDialogOpen(true)}
              disabled={actionsDisabled}
              className="w-full gap-2"
            >
              {prodDeployM.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <TriangleAlert className="h-4 w-4" />
              )}
              Release to Production
            </Button>
            <p className="text-[11px] font-mono text-muted-foreground text-center">
              Play production · App Store review
            </p>
          </div>
        </div>
      </div>

      <Dialog
        open={prodDialogOpen}
        onOpenChange={(open) => {
          if (prodDeployM.isPending) return;
          // A half-armed cancel must not still be armed next time the dialog opens.
          if (!open) setConfirmingCancel(false);
          setProdDialogOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Release to Production</DialogTitle>
            <DialogDescription>
              This builds {ref} and{" "}
              {[
                deployAndroid && "ships it to the Google Play production track",
                deployIos &&
                  "submits the build for Apple review, set to release automatically once approved",
              ]
                .filter(Boolean)
                .join(" and ")}
              . Not trivially reversible.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="rounded-md border border-border bg-muted/30 p-3 text-xs font-mono space-y-1">
              <div>
                branch: <span className="text-foreground">{ref}</span>
              </div>
              <div>
                version: <span className="text-foreground">{marketingVersion || "—"}</span>
              </div>
              <div>
                platforms:{" "}
                <span className="text-foreground">
                  {[deployIos && "iOS", deployAndroid && "Android"].filter(Boolean).join(" + ") ||
                    "none"}
                </span>
              </div>
            </div>

            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">
                Release notes / What&apos;s New
              </label>
              <Textarea
                value={releaseNotes}
                onChange={(e) => setReleaseNotes(e.target.value)}
                placeholder={DEFAULT_RELEASE_NOTES}
                rows={4}
              />
              <p className="text-xs text-muted-foreground mt-1">
                {usingDefaultNotes ? (
                  <>
                    Left empty, so {storesLabel} {deployIos && deployAndroid ? "get" : "gets"} the
                    default text: <span className="text-foreground">{DEFAULT_RELEASE_NOTES}</span>
                  </>
                ) : (
                  <>
                    Sent to {storesLabel}.
                    {deployAndroid && " Play truncates anything past 500 characters."}
                  </>
                )}
                {deployIos && (
                  <>
                    {" "}
                    Apple needs a What&apos;s New in every language of the listing, so each language
                    that has none yet gets this text too.
                  </>
                )}
              </p>
            </div>

            {deployIos && (
              <div className="rounded-md border border-border bg-muted/30 p-3 text-xs space-y-1.5">
                <p className="font-medium flex items-center gap-1.5">
                  {ascFetching && <Loader2 className="h-3 w-3 animate-spin" />}
                  App Store Connect
                </p>
                {ascFetching && !ascState ? (
                  <p className="text-muted-foreground">Checking what version the store expects…</p>
                ) : !ascState?.available ? (
                  <p className="text-muted-foreground">
                    Not connected, so the version above was not checked against the store. Make sure
                    it is higher than whatever is published.
                  </p>
                ) : ascState.error ? (
                  <p className="text-muted-foreground">{ascState.error}</p>
                ) : (
                  <>
                    {ascState.editable && (
                      <p className="text-muted-foreground">
                        Open and waiting for a build:{" "}
                        <span className="text-foreground font-mono">
                          {ascState.editable.versionString}
                        </span>{" "}
                        ({humanState(ascState.editable.state)})
                      </p>
                    )}
                    {ascState.live && (
                      <p className="text-muted-foreground">
                        On sale now:{" "}
                        <span className="text-foreground font-mono">
                          {ascState.live.versionString}
                        </span>
                      </p>
                    )}
                    {!ascState.editable && !ascState.live && !ascState.inFlight && (
                      <p className="text-muted-foreground">No versions yet — this is the first.</p>
                    )}
                    {ascState.suggested && !versionTouched && (
                      <p className="text-muted-foreground">{ascState.suggested.reason}</p>
                    )}
                    {versionTouched && ascState.suggested && (
                      <p className="text-muted-foreground">
                        You changed the version by hand. The store suggested{" "}
                        <button
                          type="button"
                          className="text-foreground font-mono underline underline-offset-2"
                          onClick={() => setVersionTouched(false)}
                        >
                          {ascState.suggested.major}.{ascState.suggested.minor}
                        </button>
                        .
                      </p>
                    )}
                  </>
                )}
              </div>
            )}

            {ascRejection && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
                <p className="font-medium">This app has a rejected version.</p>
                <p className="text-muted-foreground mt-1">{ascRejection}</p>
                {ascState?.ascAppId && (
                  <a
                    href={`https://appstoreconnect.apple.com/apps/${ascState.ascAppId}/resolutioncenter`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 mt-1.5 text-primary hover:underline"
                  >
                    Open Resolution Center <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                <p className="text-muted-foreground mt-1.5">
                  Apple does not expose the rejection message itself over its API, so the reason
                  only lives in there.
                </p>
              </div>
            )}

            {ascBlocker && (
              <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-xs">
                <p className="font-medium">This release cannot go out yet.</p>
                <p className="text-muted-foreground mt-1">{ascBlocker.message}</p>
                {ascState?.ascAppId && (
                  <a
                    href={`https://appstoreconnect.apple.com/apps/${ascState.ascAppId}/resolutioncenter`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 mt-1.5 text-primary hover:underline"
                  >
                    Open Resolution Center <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                {ascBlocker.rejectedSteps && (
                  <ol className="mt-2 space-y-1.5 text-muted-foreground list-decimal pl-4">
                    <li>
                      Read what Apple actually asked for in Resolution Center. Everything below
                      depends on it.
                    </li>
                    <li>
                      If it is the store listing, fix the texts or screenshots in this app&apos;s{" "}
                      <Link
                        to="/apps/$id"
                        params={{ id: appId }}
                        search={{ tab: "store" }}
                        className="text-foreground underline underline-offset-2"
                      >
                        Store tab
                      </Link>
                      , and privacy or age rating in App Store Connect. No new build is involved.
                    </li>
                    <li>
                      If it is the app itself, fix the code, merge to {ref}, then use{" "}
                      <span className="text-foreground">Deploy to Testing</span>. That uploads the
                      build to App Store Connect the same way a production release does — it just
                      does not submit it.
                    </li>
                    <li>
                      In App Store Connect, open the version, remove the old build and select the
                      one you just uploaded.
                    </li>
                    <li>
                      Submit from there, replying to Apple on the existing thread. The release does
                      not come back through this button.
                    </li>
                  </ol>
                )}
                {ascBlocker.cancellable && (
                  <div className="mt-2.5 flex items-center gap-2">
                    <Button
                      size="sm"
                      variant={confirmingCancel ? "destructive" : "outline"}
                      disabled={cancelSubmissionM.isPending}
                      onClick={() =>
                        confirmingCancel ? cancelSubmissionM.mutate() : setConfirmingCancel(true)
                      }
                      className="gap-1.5 h-7 text-xs"
                    >
                      {cancelSubmissionM.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
                      {confirmingCancel
                        ? "Yes, withdraw it from Apple"
                        : "Cancel the open submission"}
                    </Button>
                    {confirmingCancel && !cancelSubmissionM.isPending && (
                      <button
                        onClick={() => setConfirmingCancel(false)}
                        className="text-muted-foreground hover:text-foreground underline underline-offset-2"
                      >
                        Keep it
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
              <p className="font-medium">
                First release of an app? Complete its store listing first.
              </p>
              <p className="text-muted-foreground mt-1">
                Apple and Google refuse a first release with an incomplete listing. Fill in the
                name, description, screenshots and languages in the app&apos;s{" "}
                <Link
                  to="/apps/$id"
                  params={{ id: appId }}
                  search={{ tab: "store" }}
                  className="text-foreground underline underline-offset-2"
                >
                  Store tab
                </Link>
                ; category, age rating and App Privacy in App Store Connect; and the content rating,
                data safety form and a closed test in Play Console. Once the listing is complete,
                every later release is fully automatic.
              </p>
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setProdDialogOpen(false)}
              disabled={prodDeployM.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => prodDeployM.mutate()}
              disabled={prodDeployM.isPending || !!ascBlocker || ascPending}
              className="gap-2"
            >
              {(prodDeployM.isPending || ascPending) && (
                <Loader2 className="h-4 w-4 animate-spin" />
              )}
              {ascPending ? "Checking App Store Connect…" : "Confirm production release"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

const FAILED_CONCLUSIONS = ["failure", "timed_out", "startup_failure"];

const TARGET_LABEL: Record<RunTarget, string> = {
  testing: "Testing",
  production: "Production",
  aab: "AAB only",
};

// Same colours as the Deploy to Testing and Release to Production buttons.
const TARGET_TONE: Record<RunTarget, string> = {
  testing: "border-primary/50 text-primary",
  production: "border-destructive/50 text-destructive",
  aab: "border-border text-muted-foreground",
};

/** Says whether a run went to testing or to production, and to which stores. */
function RunTargetLabel({
  appId,
  run,
}: {
  appId: string;
  run: { id: number; status: string; event: string };
}) {
  const targetFn = useServerFn(getRunTarget);
  const done = run.status === "completed";
  const q = useQuery({
    // A finished run's jobs never change, so it is read once more when it finishes and
    // then kept; a running one is read again with the list.
    queryKey: ["run-target", appId, run.id, done],
    queryFn: () => targetFn({ data: { appId, runId: run.id, event: run.event } }),
    staleTime: done ? Infinity : 0,
    refetchInterval: done ? false : 8000,
  });
  const info = q.data;
  if (!info?.target) return null;
  const stores = info.platforms.length > 0 ? ` · ${info.platforms.join(" + ")}` : "";
  return (
    <>
      <span
        className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-mono leading-none ${TARGET_TONE[info.target]}`}
      >
        {TARGET_LABEL[info.target]}
        {stores}
      </span>
      {info.playDraft && (
        <span className="text-[11px] text-foreground">
          Android is a draft: send it for review in Play Console
        </span>
      )}
    </>
  );
}

function RunsHistory({ appId, game }: { appId: string; game: string }) {
  const runsFn = useServerFn(listRepoRuns);
  // Which failed runs show why they failed. The newest run starts open when it failed.
  const [toggled, setToggled] = useState<Record<number, boolean>>({});
  const q = useQuery({
    queryKey: ["runs", appId, "deploy.yml"],
    queryFn: () => runsFn({ data: { appId, workflowFile: "deploy.yml" } }),
    refetchInterval: 8000,
  });

  const runs = q.data?.runs ?? [];
  const failed = (r: any) => r.status === "completed" && FAILED_CONCLUSIONS.includes(r.conclusion);
  const isOpen = (r: any) => toggled[r.id] ?? (r.id === runs[0]?.id && failed(r));

  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <span className="label-mono">recent runs</span>
        <button
          onClick={() => q.refetch()}
          className="text-muted-foreground hover:text-foreground transition-colors"
          aria-label="Refresh"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${q.isFetching ? "animate-spin" : ""}`} />
        </button>
      </div>

      {q.data?.error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive font-mono mb-2">
          {q.data.error}
        </div>
      )}

      <div className="rounded-md border border-border bg-card divide-y divide-border">
        {q.isLoading && <div className="p-4 text-xs text-muted-foreground">Loading…</div>}
        {!q.isLoading && runs.length === 0 && (
          <div className="p-4 text-xs text-muted-foreground">No runs yet.</div>
        )}
        {runs.map((r: any) => {
          const summary = (
            <>
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-xs text-muted-foreground font-mono w-12 shrink-0">
                  #{r.run_number}
                </span>
                <StatusDot status={r.status} conclusion={r.conclusion} />
                <RunTargetLabel appId={appId} run={r} />
                <span className="text-xs text-muted-foreground font-mono truncate hidden sm:inline">
                  {r.workflow_name ?? r.event} · {r.head_branch} · {r.actor}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs text-muted-foreground font-mono">
                  {formatTime(r.created_at)}
                </span>
                {failed(r) ? (
                  <span className="flex items-center gap-1 text-xs text-foreground">
                    Why it failed
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${isOpen(r) ? "rotate-180" : ""}`}
                    />
                  </span>
                ) : (
                  <ExternalLink className="h-3 w-3 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                )}
              </div>
            </>
          );
          const rowClass =
            "flex w-full items-center justify-between px-4 py-3 text-left hover:bg-accent/40 transition-colors group";
          // A failed run opens its explanation here; the others link to GitHub.
          return failed(r) ? (
            <div key={r.id}>
              <button
                type="button"
                className={rowClass}
                aria-expanded={isOpen(r)}
                onClick={() => setToggled((t) => ({ ...t, [r.id]: !isOpen(r) }))}
              >
                {summary}
              </button>
              {isOpen(r) && (
                <div className="px-4 pb-4">
                  <RunFailure appId={appId} runId={r.id} runUrl={r.html_url} game={game} />
                </div>
              )}
            </div>
          ) : (
            <a key={r.id} href={r.html_url} target="_blank" rel="noreferrer" className={rowClass}>
              {summary}
            </a>
          );
        })}
      </div>
    </section>
  );
}

/** A web game's Deploy tab: send a build to the stores, then follow its runs. */
export function AppDeployTab({
  app,
}: {
  app: {
    id: string;
    name: string;
    is_active: boolean;
    default_ref: string;
    marketing_version: string | null;
    github_owner: string;
    github_repo: string;
  };
}) {
  return (
    <>
      {app.is_active ? (
        <DeployPanel
          appId={app.id}
          defaultRef={app.default_ref}
          currentVersion={app.marketing_version}
          githubOwner={app.github_owner}
          githubRepo={app.github_repo}
        />
      ) : (
        <section className="mb-10 rounded-md border border-border bg-card p-5 text-sm text-muted-foreground">
          This app is disabled, so it can&apos;t be deployed. To deploy it again, turn on{" "}
          <span className="text-foreground">Active</span> in the{" "}
          <Link
            to="/apps/$id"
            params={{ id: app.id }}
            search={{ tab: "general" }}
            className="text-foreground underline underline-offset-2"
          >
            General tab
          </Link>{" "}
          and save the changes.
        </section>
      )}
      {app.is_active && <SteamDeploy githubOwner={app.github_owner} githubRepo={app.github_repo} />}
      <RunsHistory appId={app.id} game={app.name} />
    </>
  );
}

/**
 * A repo that also makes the game's Steam build (app-outputs.ts) shows that upload here
 * too, so every release of the game is sent from one tab. The upload belongs to the
 * console app holding the Steam page, the same one its Store → Steam shows.
 */
function SteamDeploy({ githubOwner, githubRepo }: { githubOwner: string; githubRepo: string }) {
  const steamAppId = appOutputs({ github_owner: githubOwner, github_repo: githubRepo }).steamAppId;
  const findFn = useServerFn(findSteamUploadApp);
  const q = useQuery({
    queryKey: ["steam-upload-app", steamAppId],
    queryFn: () => findFn({ data: { steamAppId: steamAppId! } }),
    enabled: steamAppId != null,
    staleTime: 5 * 60_000,
  });
  if (steamAppId == null || !q.data) return null;
  return (
    <section className="mb-10">
      <div className="mb-3">
        <span className="label-mono">steam</span>
      </div>
      <SteamUploadPanel appId={q.data.id} />
    </section>
  );
}
