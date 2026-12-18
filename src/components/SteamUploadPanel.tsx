import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ExternalLink, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/StoreListingParts";
import {
  connectSteamAccount,
  getSteamUpload,
  requestNewSteamGuardCode,
  sendSteamGuardCode,
  uploadToSteam,
  type SteamUpload,
} from "@/lib/steam-upload.functions";

/**
 * Upload to Steam, for the games the console can build for Steam (steam-build.ts): connect a
 * Steam account once, then one button builds Windows and Mac and puts them on the beta branch.
 */
export function SteamUploadPanel({ appId }: { appId: string }) {
  const getFn = useServerFn(getSteamUpload);
  const q = useQuery({
    queryKey: ["steam-upload", appId],
    queryFn: () => getFn({ data: { appId } }),
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      const kind = query.state.data?.state.kind;
      return kind === "running" ? 8000 : false;
    },
  });

  return (
    <section className="space-y-3 rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold flex items-center gap-2">
          <Upload className="h-4 w-4" /> Upload to Steam
        </h3>
        {q.data && (
          <a
            href={q.data.buildsUrl}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
          >
            Builds on Steamworks <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>
      {q.isLoading ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Checking…
        </p>
      ) : q.error ? (
        <Notice tone="error" title={(q.error as Error).message} />
      ) : (
        <SteamUploadBody appId={appId} info={q.data!} />
      )}
    </section>
  );
}

function SteamUploadBody({ appId, info }: { appId: string; info: SteamUpload }) {
  const [reconnect, setReconnect] = useState(false);
  const s = info.state;

  if (s.kind === "not-connected" || s.kind === "needs-password" || reconnect) {
    return (
      <div className="space-y-3">
        {s.kind === "needs-password" && s.reason && !reconnect && (
          <Notice tone="warn" title={s.reason}>
            Type the account's name and password again.
          </Notice>
        )}
        {s.kind === "not-connected" && <FirstTimeSteps info={info} />}
        <ConnectForm appId={appId} onDone={() => setReconnect(false)} />
        {reconnect && (
          <Button variant="ghost" size="sm" onClick={() => setReconnect(false)}>
            Cancel
          </Button>
        )}
      </div>
    );
  }

  if (s.kind === "running") {
    return (
      <p className="text-sm flex items-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        {s.login
          ? "Signing in to Steam…"
          : `Making the Windows and Mac versions and sending them to Steam. It takes about 15 minutes.`}
        <RunLink url={s.run.url} />
      </p>
    );
  }

  if (s.kind === "needs-code") {
    return <CodeForm appId={appId} badCode={s.badCode} onReconnect={() => setReconnect(true)} />;
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Makes the Windows and Mac versions of {info.title} from the game you edit (the{" "}
        <a href={info.repoUrl} target="_blank" rel="noreferrer" className="underline">
          {info.repo.split("/")[1]}
        </a>{" "}
        app) and puts them on Steam's <span className="font-mono">{info.branch}</span> branch.
        Players don't get it until you make it public on Steamworks.
      </p>
      <LastUpload info={info} />
      <UploadForm appId={appId} />
      <Button
        variant="link"
        size="sm"
        className="px-0 h-auto text-xs"
        onClick={() => setReconnect(true)}
      >
        Use another Steam account
      </Button>
    </div>
  );
}

function FirstTimeSteps({ info }: { info: SteamUpload }) {
  return (
    <div className="text-sm space-y-2">
      <p className="text-muted-foreground">
        To upload from here, the console needs a Steam account of its own. Once:
      </p>
      <ol className="list-decimal pl-5 space-y-1 text-muted-foreground">
        <li>
          Make a new Steam account just for uploads on{" "}
          <a
            href="https://store.steampowered.com/join"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            store.steampowered.com/join
          </a>
          . Not your own account: this one can only upload builds.
        </li>
        <li>
          On{" "}
          <a
            href="https://partner.steamgames.com/"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            Steamworks
          </a>
          , Users &amp; Permissions → Manage Users: add that account and, for {info.title}, give it
          «Edit App Metadata» and «Publish App Changes To Steam».
        </li>
        <li>
          On{" "}
          <a href={info.buildsUrl} target="_blank" rel="noreferrer" className="underline">
            Steamworks → Builds
          </a>
          , create a branch called <span className="font-mono">{info.branch}</span>.
        </li>
        <li>
          Type the account's name and password here. Steam will email it a code; type it here too.
        </li>
      </ol>
    </div>
  );
}

function ConnectForm({ appId, onDone }: { appId: string; onDone: () => void }) {
  const fn = useServerFn(connectSteamAccount);
  const qc = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const m = useMutation({
    mutationFn: () => fn({ data: { appId, username, password } }),
    onSuccess: () => {
      setPassword("");
      onDone();
      toast.success("Signing in to Steam. A code is on its way to the account's email.");
      void qc.invalidateQueries({ queryKey: ["steam-upload", appId] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (username.trim() && password) m.mutate();
  };
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      <div className="space-y-1">
        <Label htmlFor="steam-username">Steam account name</Label>
        <Input
          id="steam-username"
          autoComplete="off"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="steam-password">Password</Label>
        <Input
          id="steam-password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <Button type="submit" disabled={m.isPending || !username.trim() || !password}>
        {m.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
        Connect
      </Button>
      <p className="text-xs text-muted-foreground sm:col-span-3">
        The password is kept, encrypted, only until Steam lets the console in; then it's deleted.
      </p>
    </form>
  );
}

function CodeForm({
  appId,
  badCode,
  onReconnect,
}: {
  appId: string;
  badCode: boolean;
  onReconnect: () => void;
}) {
  const fn = useServerFn(sendSteamGuardCode);
  const qc = useQueryClient();
  const [code, setCode] = useState("");
  const againFn = useServerFn(requestNewSteamGuardCode);
  const again = useMutation({
    mutationFn: () => againFn({ data: { appId } }),
    onSuccess: () => {
      setCode("");
      toast.success("Signing in to Steam again. A new code is on its way.");
      void qc.invalidateQueries({ queryKey: ["steam-upload", appId] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const m = useMutation({
    mutationFn: () => fn({ data: { appId, code } }),
    onSuccess: () => {
      setCode("");
      void qc.invalidateQueries({ queryKey: ["steam-upload", appId] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim()) m.mutate();
      }}
      className="space-y-3"
    >
      <Notice
        tone={badCode ? "warn" : "info"}
        title={badCode ? "Steam didn't accept that code." : "Steam emailed a code."}
      >
        {badCode
          ? "Use the code in the newest email from Steam to the upload account's address."
          : "Steam sent it to the email address of the upload account you connected (the one you made for the console, not your own account unless they share an address). It has five letters or numbers. Type it here."}
      </Notice>
      <div className="flex gap-2 items-end">
        <div className="space-y-1">
          <Label htmlFor="steam-code">Code</Label>
          <Input
            id="steam-code"
            autoComplete="one-time-code"
            className="w-32 font-mono uppercase"
            maxLength={8}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={m.isPending || !code.trim()}>
          {m.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
          Send
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="text-muted-foreground">No email from Steam, or the code is old?</span>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="px-0 h-auto text-xs"
          disabled={again.isPending}
          onClick={() => again.mutate()}
        >
          {again.isPending && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
          Send me a new code
        </Button>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="px-0 h-auto text-xs"
          onClick={onReconnect}
        >
          Use another Steam account
        </Button>
      </div>
    </form>
  );
}

function LastUpload({ info }: { info: SteamUpload }) {
  const s = info.state;
  if (s.kind !== "ready") return null;
  if (s.rateLimited) {
    return (
      <Notice tone="warn" title="Steam has had too many sign-ins for now.">
        Try again in an hour.
      </Notice>
    );
  }
  if (!s.last) return null;
  const when = new Date(s.last.createdAt).toLocaleString();
  if (s.lastError) {
    return (
      <Notice tone="error" title={`The last upload (${when}) didn't work.`}>
        <p>{s.lastError}</p>
        <RunLink url={s.last.url} />
      </Notice>
    );
  }
  if (s.last.conclusion !== "success") return null;
  if (s.notLive) {
    return (
      <Notice
        tone="warn"
        title={`Last upload: ${when}${s.lastBuildId ? `, build ${s.lastBuildId}` : ""}. It's on Steamworks, but not on the ${info.branch} branch.`}
      >
        <p>
          Steam wouldn't put it on the {info.branch} branch, usually because that branch doesn't
          exist yet. Once: on Steamworks → Builds, create a branch called{" "}
          <span className="font-mono">{info.branch}</span>. Then, next to this build, choose{" "}
          {info.branch} in its branch list → Preview Change → Set Build Live Now. From then on,
          uploads go to {info.branch} by themselves.
        </p>
        <a
          href={info.buildsUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 mt-1 underline"
        >
          Open Builds on Steamworks <ExternalLink className="h-3 w-3" />
        </a>
      </Notice>
    );
  }
  return (
    <Notice
      title={`Last upload: ${when}${s.lastBuildId ? `, build ${s.lastBuildId}` : ""}, on the ${info.branch} branch.`}
    >
      <p>
        To try it, choose the {info.branch} branch in Steam (the game's Properties → Betas). To give
        it to every player: on Steamworks → Builds, pick that build for the «default» branch, then
        Preview Change and Set Build Live Now. Steam asks you to confirm on your phone.
      </p>
      <a
        href={info.buildsUrl}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 mt-1 underline"
      >
        Open Builds on Steamworks <ExternalLink className="h-3 w-3" />
      </a>
    </Notice>
  );
}

function UploadForm({ appId }: { appId: string }) {
  const fn = useServerFn(uploadToSteam);
  const qc = useQueryClient();
  const [description, setDescription] = useState("");
  const m = useMutation({
    mutationFn: () => fn({ data: { appId, description } }),
    onSuccess: () => {
      setDescription("");
      toast.success("Upload started.");
      void qc.invalidateQueries({ queryKey: ["steam-upload", appId] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
      className="flex flex-col gap-2 sm:flex-row sm:items-end"
    >
      <div className="space-y-1 flex-1">
        <Label htmlFor="steam-description">What changed (optional, shown on Steamworks)</Label>
        <Input
          id="steam-description"
          maxLength={200}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <Button type="submit" disabled={m.isPending} className="gap-1.5">
        {m.isPending ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Upload className="h-4 w-4" />
        )}
        Upload to Steam
      </Button>
    </form>
  );
}

function RunLink({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
    >
      Details <ExternalLink className="h-3 w-3" />
    </a>
  );
}
