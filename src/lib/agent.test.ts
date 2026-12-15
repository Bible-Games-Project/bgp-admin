import { describe, expect, test } from "bun:test";
import {
  AGENT_SERVICES,
  accountFrom,
  bringBranchPrompt,
  bringBranchResult,
  followedPush,
  isStrayBranchName,
  sortStrayBranches,
  strayBranchFrom,
  agentSettingsFrom,
  attachmentKind,
  attachmentMaxBytes,
  ATTACHMENT_ACCEPT,
  attachmentProblem,
  attachmentType,
  accountFullFrom,
  accountLimitFailure,
  budgetExhaustedMessage,
  budgetExhaustedShort,
  withLimitReached,
  cleanEvent,
  domainRule,
  environmentFrom,
  fixPreviewPrompt,
  isClaudeToken,
  isCloudflareTrouble,
  isDeployKey,
  parseDomains,
  parseVariables,
  previewDeployState,
  previewSrc,
  resetLabel,
  runnerView,
  safeFileName,
  sameSecret,
  serviceKeyFrom,
  serviceKeyVerdict,
  sortOutTurns,
  startableTurns,
  limitBackAt,
  waitingForLimitLabel,
  turnWeeklySpend,
  usageIsStale,
  weeklyBudgetFrom,
  windowSpent,
} from "./agent";

const now = new Date("2026-11-02T20:00:00Z");

describe("runnerView", () => {
  test("online when heard from recently", () => {
    const row = { last_seen_at: "2026-11-02T19:59:00Z", host: "debian", version: "1", busy: false };
    expect(runnerView(row, now)).toEqual({
      online: true,
      lastSeenAt: row.last_seen_at,
      host: "debian",
      version: "1",
      busy: false,
    });
  });

  test("offline after a few minutes of silence, or never seen", () => {
    expect(
      runnerView(
        { last_seen_at: "2026-11-02T19:50:00Z", host: null, version: null, busy: false },
        now,
      ).online,
    ).toBe(false);
    expect(runnerView(null, now).online).toBe(false);
  });
});

describe("accountFrom", () => {
  test("reads what the server reports", () => {
    expect(
      accountFrom({ last4: "AbCd", linkedAt: "2026-11-02T19:00:00Z", linkedBy: "a@b.c" }),
    ).toEqual({
      last4: "AbCd",
      linkedAt: "2026-11-02T19:00:00Z",
      linkedBy: "a@b.c",
      rejectedAt: null,
    });
  });

  test("no account without last4", () => {
    expect(accountFrom(null)).toBeNull();
    expect(accountFrom({ token: "sk-ant-oat01-x" })).toBeNull();
  });
});

describe("agentSettingsFrom", () => {
  test("defaults, and ignores values that aren't offered", () => {
    expect(agentSettingsFrom([])).toEqual({
      model: "claude-opus-5-5",
      effort: "medium",
      weeklyBudgetPercent: 10,
    });
    expect(
      agentSettingsFrom([
        { key: "agent_model", value: "claude-sonnet-5-5" },
        { key: "agent_effort", value: "turbo" },
        { key: "agent_weekly_budget_percent", value: 25 },
      ]),
    ).toEqual({ model: "claude-sonnet-5-5", effort: "medium", weeklyBudgetPercent: 25 });
  });

  test("the weekly share: 0 is no limit, nonsense is the default", () => {
    const share = (value: unknown) =>
      agentSettingsFrom([{ key: "agent_weekly_budget_percent", value }]).weeklyBudgetPercent;
    expect(share(0)).toBe(0);
    expect(share("12.5")).toBe(12.5);
    expect(share(101)).toBe(10);
    expect(share("lots")).toBe(10);
  });
});

describe("the weekly share", () => {
  const window = "2026-11-06T06:00:00.000Z";
  const usage = (percent: number, resetsAt: string | null = window) => ({
    weekly: { percent, resetsAt },
    fiveHour: { percent: 3, resetsAt: null },
  });

  test("a message spends the difference between Claude's first and last report", () => {
    expect(turnWeeklySpend(usage(54), usage(57))).toEqual({ spent: 3, resetsAt: window });
    // The limit reset during the message: nothing is attributed to either window.
    expect(turnWeeklySpend(usage(99), usage(1, "2026-11-13T06:00:00.000Z"))).toEqual({
      spent: 0,
      resetsAt: "2026-11-13T06:00:00.000Z",
    });
    expect(turnWeeklySpend(null, usage(57))).toEqual({ spent: 0, resetsAt: window });
    expect(turnWeeklySpend(usage(54), null)).toBeNull();
    expect(turnWeeklySpend(usage(60), usage(57))!.spent).toBe(0);
  });

  test("adds up the current window's messages against the share", () => {
    const now = new Date("2026-11-03T10:00:00Z");
    expect(weeklyBudgetFrom(10, usage(57), [3, 2.5, null], now)).toEqual({
      percent: 10,
      spent: 5.5,
      resetsAt: window,
      exhausted: false,
      accountFull: null,
    });
    expect(weeklyBudgetFrom(10, usage(57), [7, 3], now).exhausted).toBe(true);
    expect(weeklyBudgetFrom(0, usage(57), [70, 30], now).exhausted).toBe(false);
  });

  test("a window that has passed, or none reported yet, counts as unused", () => {
    const later = new Date("2026-11-08T10:00:00Z");
    expect(weeklyBudgetFrom(10, usage(57), [7, 3], later)).toEqual({
      percent: 10,
      spent: 0,
      resetsAt: null,
      exhausted: false,
      accountFull: null,
    });
    expect(weeklyBudgetFrom(10, null, [7, 3]).resetsAt).toBeNull();
  });

  test("messages that ran at the same time count what they shared once", () => {
    const turn = (spent: number | null, endedAt: number | null) => ({
      weekly_spent: spent,
      usage: endedAt === null ? null : usage(endedAt),
    });
    // One after the other: added up
    expect(windowSpent([turn(3, 53), turn(2, 57)], window)).toBe(5);
    // A ran 50 → 54 while B ran 51 → 55: together 50 → 55
    expect(windowSpent([turn(4, 54), turn(4, 55)], window)).toBe(5);
    expect(windowSpent([turn(4, 55), turn(4, 54)], window)).toBe(5);
    // B inside A, and one that only touches the end of the other
    expect(windowSpent([turn(6, 56), turn(2, 54), turn(1, 57)], window)).toBe(7);
    // A spend whose end isn't known (or is in another window) counts whole; nothing counts nothing
    expect(windowSpent([turn(2, null), turn(3, 53)], window)).toBe(5);
    expect(
      windowSpent(
        [{ weekly_spent: 2, usage: usage(10, "2026-11-13T06:00:00.000Z") }, turn(3, 53)],
        window,
      ),
    ).toBe(5);
    expect(windowSpent([turn(0, 50), turn(null, 51)], window)).toBe(0);
  });

  test("a message still running counts what it has used so far, and goes up with it", () => {
    const turn = (spent: number, endedAt: number) => ({
      weekly_spent: spent,
      usage: usage(endedAt),
    });
    // A finished 50 → 53; B is running and the server has reported 53 → 54, then 53 → 56
    expect(windowSpent([turn(3, 53), turn(1, 54)], window)).toBe(4);
    expect(windowSpent([turn(3, 53), turn(3, 56)], window)).toBe(6);
  });

  test("says when it resets, in Madrid time", () => {
    expect(resetLabel(window)).toBe("Friday at 07:00");
    expect(resetLabel(null)).toBe("when the limit resets");
    expect(
      budgetExhaustedMessage({
        percent: 10,
        spent: 10.2,
        resetsAt: window,
        exhausted: true,
        accountFull: null,
      }),
    ).toContain("10% of it");
  });

  test("the account's whole limit used up stops the chat even with share left, and says so", () => {
    const now = new Date("2026-11-03T10:00:00Z");
    // The chat used 9% of its 30%, but Claude Code elsewhere used the rest of the account
    const budget = weeklyBudgetFrom(30, usage(100), [9], now);
    expect(budget.exhausted).toBe(true);
    expect(budget.accountFull).toEqual({ window: "weekly", resetsAt: window });
    const said = budgetExhaustedMessage(budget);
    expect(said).toContain("all of its weekly limit");
    expect(said).toContain("9% of 30%");
    expect(said).toContain("Friday at 07:00");
    expect(budgetExhaustedShort(budget)).toContain("weekly limit is used up until Friday at 07:00");
    // Without a share
    expect(budgetExhaustedMessage(weeklyBudgetFrom(0, usage(100), [], now))).toContain(
      "can't work until Friday at 07:00. The account is shared",
    );
    // The five-hour limit counts too; a limit that has reset doesn't
    const fiveHour = { percent: 100, resetsAt: "2026-11-03T12:00:00.000Z" };
    expect(accountFullFrom({ ...usage(40), fiveHour }, now)).toEqual({
      window: "fiveHour",
      resetsAt: fiveHour.resetsAt,
    });
    expect(accountFullFrom(usage(100), new Date("2026-11-08T10:00:00Z"))).toBeNull();
    expect(accountFullFrom(usage(99.9), now)).toBeNull();
  });

  test("a message Claude stopped at the account's limit says it's the account's, not the share", () => {
    const now = new Date("2026-11-03T10:00:00Z");
    const cli =
      "Claude didn't finish properly: You've hit your weekly limit · resets Dec 14, 10pm (Europe/Madrid).";
    // With the reset Claude reported in its usage
    const known = accountLimitFailure(cli, usage(100), now)!;
    expect(known.window).toBe("weekly");
    expect(known.message).toContain("whole account's limit");
    expect(known.message).toContain("from Friday at 07:00");
    // Without it, Claude's own words for when
    expect(accountLimitFailure(cli, null, now)!.message).toContain(
      "from Dec 14, 10pm (Europe/Madrid)",
    );
    // What the build server says since this change, and the session (five-hour) limit
    const server =
      "The Claude account has used up its limit for now. Try again when it resets. Claude said: You've hit your session limit · resets 3pm";
    expect(accountLimitFailure(server, null, now)).toMatchObject({ window: "fiveHour" });
    expect(accountLimitFailure(server, null, now)!.message).toContain("from 3pm");
    expect(accountLimitFailure("Claude ran out of memory on the build server.", null)).toBeNull();
    expect(accountLimitFailure(null, null)).toBeNull();
  });

  test("a limit Claude refused for is marked as used up, when its reset is known", () => {
    expect(withLimitReached(usage(97), "weekly")!.weekly!.percent).toBe(100);
    expect(withLimitReached(usage(97), "fiveHour")).toEqual(usage(97));
    expect(withLimitReached(null, "weekly")).toBeNull();
  });
});

test("usageIsStale after a quarter of an hour, or with no time", () => {
  const at = new Date("2026-11-04T08:00:00Z");
  const usage = (iso: string) => ({ weekly: { percent: 1, resetsAt: null }, at: iso });
  expect(usageIsStale(usage("2026-11-04T07:50:00Z"), at)).toBe(false);
  expect(usageIsStale(usage("2026-11-04T07:40:00Z"), at)).toBe(true);
  expect(usageIsStale({ weekly: { percent: 1, resetsAt: null } }, at)).toBe(true);
  expect(usageIsStale(null, at)).toBe(true);
});

describe("attachments", () => {
  test("what can be attached, by the file's name", () => {
    expect(attachmentType("Captura de pantalla.PNG")).toBe("image/png");
    expect(attachmentType("brief.pdf")).toBe("application/pdf");
    expect(attachmentType("notes.md")).toBe("text/markdown");
    expect(attachmentType("Animal Puzzle Fun 2.txt.mp3")).toBe("audio/mpeg");
    expect(attachmentType("jump.WAV")).toBe("audio/wav");
    expect(attachmentKind("audio/mpeg")).toBe("audio");
    expect(attachmentKind("image/png")).toBe("image");
    expect(attachmentType("IMG_4021.MOV")).toBe("video/quicktime");
    expect(attachmentType("clip.mp4")).toBe("video/mp4");
    expect(attachmentType("clip.webm")).toBe("video/webm");
    expect(attachmentKind("video/quicktime")).toBe("video");
    expect(attachmentMaxBytes("video/mp4")).toBe(50 * 1024 * 1024);
    expect(attachmentMaxBytes("image/png")).toBe(20 * 1024 * 1024);
    expect(ATTACHMENT_ACCEPT).toContain(".mov");
    expect(ATTACHMENT_ACCEPT).toContain("video/quicktime");
    expect(attachmentType("photo.heic")).toBeNull();
    expect(attachmentType("archive.zip")).toBeNull();
    expect(attachmentType("noext")).toBeNull();
  });

  test("why a file can't be attached", () => {
    expect(attachmentProblem({ name: "photo.heic", size: 10 })).toContain("only images");
    expect(attachmentProblem({ name: "big.pdf", size: 30 * 1024 * 1024 })).toContain("20 MB");
    expect(attachmentProblem({ name: "empty.txt", size: 0 })).toContain("empty");
    expect(attachmentProblem({ name: "ok.jpg", size: 1000 })).toBeNull();
    expect(attachmentProblem({ name: "IMG_4021.MOV", size: 30 * 1024 * 1024 })).toBeNull();
    expect(attachmentProblem({ name: "long.mov", size: 80 * 1024 * 1024 })).toContain(
      "a video can be 50 MB at most",
    );
    expect(attachmentProblem({ name: "photo.heic", size: 10 })).toContain("videos (MP4, MOV");
  });

  test("safe file names keep the extension", () => {
    expect(safeFileName("Captura de pantalla 2026-11-03 a las 10.12.png")).toBe(
      "Captura-de-pantalla-2026-11-03-a-las-10.12.png",
    );
    expect(safeFileName("../../etc/passwd")).toBe("etc/passwd".replace("/", "-"));
    expect(safeFileName("")).toBe("file");
  });
});

describe("cleanEvent", () => {
  test("keeps text and steps, trimmed to size", () => {
    expect(cleanEvent({ kind: "text", body: { text: "Hecho." } })).toEqual({
      kind: "text",
      body: { text: "Hecho." },
    });
    const step = cleanEvent({
      kind: "step",
      body: {
        tool: "TodoWrite",
        label: "Updated the plan",
        todos: [{ content: "Add level 2", status: "in_progress" }, null],
      },
    });
    expect(step).toEqual({
      kind: "step",
      body: {
        tool: "TodoWrite",
        label: "Updated the plan",
        todos: [{ content: "Add level 2", status: "in_progress" }],
      },
    });
    expect(
      (cleanEvent({ kind: "text", body: { text: "x".repeat(30_000) } })!.body as { text: string })
        .text,
    ).toHaveLength(20_000);
  });

  test("drops anything else", () => {
    expect(cleanEvent({ kind: "text", body: { text: "   " } })).toBeNull();
    expect(cleanEvent({ kind: "html", body: { text: "<b>" } })).toBeNull();
    expect(cleanEvent({ kind: "step", body: {} })).toBeNull();
    expect(cleanEvent("text")).toBeNull();
  });
});

test("sameSecret", () => {
  expect(sameSecret("abc123", "abc123")).toBe(true);
  expect(sameSecret("abc124", "abc123")).toBe(false);
  expect(sameSecret("abc", "abc123")).toBe(false);
  expect(sameSecret("", "")).toBe(false);
});

test("token and key formats", () => {
  expect(isClaudeToken("sk-ant-oat01-" + "a".repeat(40))).toBe(true);
  expect(isClaudeToken("sk-ant-api03-" + "a".repeat(40))).toBe(false);
  expect(
    isDeployKey("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGl8 bgp-agent Bible-Games-Project/bible-rpg"),
  ).toBe(true);
  expect(isDeployKey("ssh-rsa AAAAB3Nza")).toBe(false);
  expect(isDeployKey("ssh-ed25519 AAAA\nssh-ed25519 BBBB")).toBe(false);
});

describe("previewDeployState", () => {
  const steps = (deploy: string, build = "success") => [
    { name: "Install dependencies", status: "completed", conclusion: "success" },
    { name: "Build", status: "completed", conclusion: build },
    { name: "Deploy to Cloudflare Pages", status: "completed", conclusion: deploy },
  ];
  const run = (status: string, conclusion: string | null) => ({
    status,
    conclusion,
    html_url: "https://github.com/run/1",
  });

  test("waiting until GitHub has a run, building while it runs", () => {
    expect(previewDeployState(null, [])).toEqual({ state: "waiting" });
    expect(previewDeployState(run("in_progress", null), [])).toEqual({
      state: "building",
      runUrl: "https://github.com/run/1",
    });
  });

  test("live only when the deploy step ran", () => {
    expect(previewDeployState(run("completed", "success"), steps("success"))).toEqual({
      state: "live",
      runUrl: "https://github.com/run/1",
    });
  });

  test("a green run whose deploy was skipped is a failed build", () => {
    expect(previewDeployState(run("completed", "success"), steps("skipped"))).toEqual({
      state: "failed",
      runUrl: "https://github.com/run/1",
      step: "Build",
    });
    expect(
      previewDeployState(run("completed", "failure"), steps("skipped", "failure")),
    ).toMatchObject({ step: "Build" });
  });
});

describe("a preview Cloudflare failed to publish", () => {
  const deployStep = "Deploy to Cloudflare Pages";
  // From exodus-serpent-saga's preview runs during Cloudflare's outage of 13 November 2026.
  const unavailable = [
    "Creating the Cloudflare Pages project bgp-exodus-serpent-saga",
    "✘ [ERROR] Received a malformed response from the API",
    "  no healthy upstream",
    "  POST /accounts/***/pages/projects -> 503 Service Unavailable",
    "Error: Process completed with exit code 1.",
  ].join("\n");
  const functionFailed = [
    "🌎 Deploying...",
    "✘ [ERROR] Deployment failed!",
    "  \tFailed to publish your Function. Got error: Unknown internal error occurred.",
    "Error: Process completed with exit code 1.",
  ].join("\n");

  test("is Cloudflare's trouble when its servers fail the deploy step", () => {
    expect(isCloudflareTrouble(deployStep, unavailable)).toBe(true);
    expect(isCloudflareTrouble(deployStep, functionFailed)).toBe(true);
  });

  test("is the game's when the build failed or Cloudflare refused it", () => {
    expect(isCloudflareTrouble("Build", unavailable)).toBe(false);
    expect(isCloudflareTrouble(null, "")).toBe(false);
    expect(
      isCloudflareTrouble(
        deployStep,
        "✘ [ERROR] A request to the Cloudflare API (/accounts/***/pages/projects) failed.\n  Authentication error [code: 10000]",
      ),
    ).toBe(false);
    expect(
      isCloudflareTrouble(
        deployStep,
        "✘ [ERROR] Error: Pages only supports files up to 25 MiB in size",
      ),
    ).toBe(false);
  });
});

test("fixPreviewPrompt carries the error", () => {
  expect(fixPreviewPrompt("")).not.toContain("```");
  expect(fixPreviewPrompt("error TS2304: Cannot find name 'x'")).toContain("Cannot find name 'x'");
});

test("previewSrc adds a cache-busting parameter", () => {
  expect(previewSrc("https://bgp-bible-rpg.pages.dev", "abc")).toBe(
    "https://bgp-bible-rpg.pages.dev/?bgp_preview=abc",
  );
});

describe("internet and keys", () => {
  test("the websites box takes what Claude Code's environment shows, and only public sites", () => {
    const { domains, problems } = parseDomains(
      "api.openai.com\nhttps://api.elevenlabs.io/v1\n*.googleapis.com, api.openai.com\n# a comment\nregistry.npmjs.org\n\n",
    );
    expect(domains).toEqual(["api.openai.com", "api.elevenlabs.io", "*.googleapis.com"]);
    expect(problems).toEqual([]);
    expect(parseDomains("192.168.1.24 localhost").problems).toHaveLength(2);
    expect(domainRule("API.OpenAI.com:443")).toBe("api.openai.com");
  });

  test("the keys box reads .env lines, quotes and export included", () => {
    const { variables, problems } = parseVariables(
      [
        "# from Claude Code",
        "OPENAI_API_KEY=sk-proj-abc",
        'export ELEVENLABS_API_KEY="xi-123"',
        "SPACED = 'a b'",
        "",
      ].join("\n"),
    );
    expect(variables).toEqual({
      OPENAI_API_KEY: "sk-proj-abc",
      ELEVENLABS_API_KEY: "xi-123",
      SPACED: "a b",
    });
    expect(problems).toEqual([]);
  });

  test("the keys box says what's wrong, line by line", () => {
    const { variables, problems } = parseVariables(
      "OPENAI_API_KEY=\njust some text\nCLAUDE_CODE_OAUTH_TOKEN=x\nHTTPS_PROXY=http://x\n9X=1",
    );
    expect(variables).toEqual({});
    expect(problems).toEqual([
      "OPENAI_API_KEY has no value.",
      "Line 2 has no “=”: write it as NAME=value.",
      "CLAUDE_CODE_OAUTH_TOKEN is set by the build server itself.",
      "HTTPS_PROXY is set by the build server itself.",
      "9X isn't a valid name.",
    ]);
  });

  test("environmentFrom keeps names and last four, whatever the server sent", () => {
    expect(environmentFrom(null)).toEqual({
      domains: [],
      variables: [],
      updatedAt: null,
      updatedBy: null,
    });
    expect(
      environmentFrom({
        domains: ["api.openai.com", 3],
        variables: [{ name: "OPENAI_API_KEY", last4: "WXYZ", value: "leak" }, { last4: "x" }],
        updatedAt: "2026-11-05T12:00:00Z",
      }),
    ).toEqual({
      domains: ["api.openai.com"],
      variables: [{ name: "OPENAI_API_KEY", last4: "WXYZ" }],
      updatedAt: "2026-11-05T12:00:00Z",
      updatedBy: null,
    });
  });
});

describe("connecting a service with its key", () => {
  const [openai, elevenlabs] = AGENT_SERVICES;
  const key = "sk-proj-AbCdEf0123456789XyZ";

  test("the key alone, its line from Claude Code, or all the lines", () => {
    expect(serviceKeyFrom(`  ${key}\n`, openai)).toEqual({ key });
    expect(serviceKeyFrom(`OPENAI_API_KEY=${key}`, openai)).toEqual({ key });
    expect(serviceKeyFrom(`export OPENAI_API_KEY="${key}"`, openai)).toEqual({ key });
    expect(
      serviceKeyFrom(`ELEVENLABS_API_KEY=sk_0123456789abcdef0123\nOPENAI_API_KEY=${key}`, openai),
    ).toEqual({ key });
    expect(serviceKeyFrom("sk_0123456789abcdef0123456789", elevenlabs)).toEqual({
      key: "sk_0123456789abcdef0123456789",
    });
  });

  test("says plainly what's wrong with what was pasted", () => {
    expect(serviceKeyFrom("", openai)).toEqual({ problem: "Paste the key first." });
    expect(serviceKeyFrom("sk-proj-abc", openai)).toEqual({
      problem: "That's too short to be a key. Copy it again, whole.",
    });
    expect(serviceKeyFrom(`OPENAI_API_KEY=${key}`, elevenlabs)).toEqual({
      problem: "That's the OpenAI key: paste it in the OpenAI box.",
    });
    expect(serviceKeyFrom("my key is sk-proj-AbCdEf0123456789XyZ", openai)).toEqual({
      problem: "A key has no spaces. Copy it again, on its own.",
    });
    expect(serviceKeyFrom("A=1\nB=2", openai)).toEqual({
      problem: "Paste only the key, or the line that starts with OPENAI_API_KEY=.",
    });
  });

  test("only a plain 'invalid key' answer stops it", () => {
    // What both services answered a made-up key on 2026-11-05
    const openaiInvalid = {
      error: { message: "Incorrect API key provided: sk-proj-***0000.", code: "invalid_api_key" },
    };
    const elevenInvalid = { detail: { status: "invalid_api_key", message: "Invalid API key" } };
    expect(serviceKeyVerdict("openai", 401, openaiInvalid)).toBe("invalid");
    expect(serviceKeyVerdict("elevenlabs", 401, elevenInvalid)).toBe("invalid");
    expect(serviceKeyVerdict("openai", 200, {})).toBe("ok");
    // A key limited to some things, a service in trouble, no answer at all
    expect(
      serviceKeyVerdict("openai", 401, { error: { message: "Missing scopes: api.model.read" } }),
    ).toBe("unknown");
    expect(
      serviceKeyVerdict("elevenlabs", 401, { detail: { status: "missing_permissions" } }),
    ).toBe("unknown");
    expect(serviceKeyVerdict("openai", 503, null)).toBe("unknown");
  });
});

describe("the preview the page follows", () => {
  const claude = { pushedSha: "a".repeat(40), finishedAt: "2026-11-07T10:00:00Z" };
  const page = { sha: "b".repeat(40), at: Date.parse("2026-11-07T10:05:00Z"), firstPreview: true };

  test("is Claude's last push when nothing was pushed from the page", () => {
    expect(followedPush(claude, null)).toEqual({
      sha: claude.pushedSha,
      since: Date.parse(claude.finishedAt),
      page: null,
    });
    expect(followedPush(null, null)).toBeNull();
    expect(followedPush({ pushedSha: null, finishedAt: null }, null)).toBeNull();
  });

  test("is the page's push until Claude pushes after it", () => {
    expect(followedPush(claude, page)).toEqual({ sha: page.sha, since: page.at, page });
    expect(followedPush(null, page)?.sha).toBe(page.sha);
    const later = { pushedSha: "c".repeat(40), finishedAt: "2026-11-07T10:20:00Z" };
    expect(followedPush(later, page)?.sha).toBe(later.pushedSha);
    expect(followedPush(later, page)?.page).toBeNull();
  });
});

describe("work on other branches", () => {
  test("only claude/ branches other than main count", () => {
    expect(isStrayBranchName("claude/laughing-einstein-qb1ywb", "main")).toBe(true);
    expect(isStrayBranchName("main", "main")).toBe(false);
    expect(isStrayBranchName("lovable-sync", "main")).toBe(false);
    expect(isStrayBranchName("claude/../main", "main")).toBe(false);
    expect(isStrayBranchName("claude/a b", "main")).toBe(false);
    expect(isStrayBranchName("claude/x", "claude/x")).toBe(false);
  });

  test("a branch counts when it has work main doesn't, described by its newest commit", () => {
    // Shaped like GitHub's compare of bible-xp's main with its web session's branch
    const compare = {
      ahead_by: 16,
      html_url: "https://github.com/o/r/compare/main...claude/x",
      commits: [
        { commit: { message: "feat: older", committer: { date: "2026-10-22T14:10:30Z" } } },
        {
          commit: {
            message: "feat: three more songs\n\nLonger body",
            committer: { date: "2026-11-07T08:29:55Z" },
          },
        },
      ],
    };
    expect(strayBranchFrom("claude/x", compare)).toEqual({
      name: "claude/x",
      ahead: 16,
      lastCommitAt: "2026-11-07T08:29:55Z",
      lastMessage: "feat: three more songs",
      url: "https://github.com/o/r/compare/main...claude/x",
    });
    expect(strayBranchFrom("claude/x", { ahead_by: 0, commits: [] })).toBeNull();
    expect(strayBranchFrom("claude/x", {})).toBeNull();
  });

  test("newest work comes first", () => {
    const b = (name: string, lastCommitAt: string | null) => ({
      name,
      ahead: 1,
      lastCommitAt,
      lastMessage: "",
      url: "",
    });
    const sorted = sortStrayBranches([
      b("claude/old", "2026-10-01T00:00:00Z"),
      b("claude/none", null),
      b("claude/new", "2026-11-07T00:00:00Z"),
    ]);
    expect(sorted.map((x) => x.name)).toEqual(["claude/new", "claude/old", "claude/none"]);
  });

  test("GitHub's answer to the merge", () => {
    expect(bringBranchResult(201, { sha: "f".repeat(40) })).toEqual({
      state: "merged",
      sha: "f".repeat(40),
    });
    expect(bringBranchResult(204, null)).toEqual({ state: "up_to_date" });
    expect(bringBranchResult(409, null)).toEqual({ state: "conflict" });
    expect(bringBranchResult(404, null)).toBeNull();
    expect(bringBranchResult(201, {})).toBeNull();
  });

  test("the message for Claude names the branch and where it goes", () => {
    const prompt = bringBranchPrompt("claude/x", "main");
    expect(prompt).toContain("`origin/claude/x` into `main`");
    expect(prompt).toContain("bun run build");
  });
});

describe("several messages at once", () => {
  const turn = (id: string, status: string, app: string | null, chat = `chat-${app ?? id}`) => ({
    id,
    status,
    app_id: app,
    chat_id: chat,
  });

  test("a server from before version 6 lost every running message, and takes the oldest", () => {
    const pending = [turn("a", "running", "eden"), turn("b", "queued", "eden", "chat-new")];
    const { lost, candidates } = sortOutTurns(pending, undefined, undefined);
    expect(lost).toEqual(["a"]);
    expect(candidates.map((t) => t.id)).toEqual(["b"]);
  });

  test("keeps what the server is on, and skips its games and chats", () => {
    const pending = [
      turn("a", "running", "eden"),
      turn("b", "running", null, "ruben-pau"),
      turn("c", "running", "ascent"),
      turn("d", "queued", "eden", "chat-eden-2"),
      turn("e", "queued", null, "ruben-pau"),
      turn("f", "queued", "ascent"),
      turn("g", "queued", "didactic"),
      turn("h", "queued", null, "ruben-joan"),
    ];
    const { lost, candidates } = sortOutTurns(pending, ["a", "b"], 2);
    expect(lost).toEqual(["c"]);
    // ascent's message was lost, so its next one may start
    expect(candidates.map((t) => t.id)).toEqual(["f", "g", "h"]);
  });

  test("takes nothing when the server has no room", () => {
    const pending = [turn("a", "running", "eden"), turn("b", "queued", "ascent")];
    expect(sortOutTurns(pending, ["a"], 0)).toEqual({ lost: [], candidates: [] });
  });
});

describe("a queue for when the limit is used up", () => {
  const queued = [
    { id: "a", chat_id: "build-1" },
    { id: "b", chat_id: "ruben" },
    { id: "c", chat_id: "unknown" },
  ];
  const kinds = new Map([
    ["build-1", "build"],
    ["ruben", "assistant"],
  ]);
  const budget = (over: Partial<Parameters<typeof limitBackAt>[0]>) => ({
    percent: 10,
    spent: 3,
    resetsAt: "2026-12-18T06:00:00.000Z",
    exhausted: false,
    accountFull: null,
    ...over,
  });

  test("with room in the limit every queued message may start", () => {
    expect(startableTurns(queued, kinds, false).map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  test("with the limit used up the Build chat's wait, and the others go on to fail", () => {
    expect(startableTurns(queued, kinds, true).map((t) => t.id)).toEqual(["b"]);
  });

  test("it starts when the share's window resets", () => {
    const b = budget({ spent: 10, exhausted: true });
    expect(limitBackAt(b)).toBe("2026-12-18T06:00:00.000Z");
    expect(waitingForLimitLabel(b)).toBe(
      `Queued: the Build chat's share is used up. It starts on its own ${resetLabel("2026-12-18T06:00:00.000Z")}.`,
    );
  });

  test("it starts when the account's limit resets, or the later of the two", () => {
    const full = { window: "fiveHour" as const, resetsAt: "2026-12-14T13:00:00.000Z" };
    expect(limitBackAt(budget({ exhausted: true, accountFull: full }))).toBe(full.resetsAt);
    expect(limitBackAt(budget({ spent: 12, exhausted: true, accountFull: full }))).toBe(
      "2026-12-18T06:00:00.000Z",
    );
    expect(waitingForLimitLabel(budget({ exhausted: true, accountFull: full }))).toContain(
      "the Claude account's limit is used up",
    );
  });

  test("without a reset time it says so plainly", () => {
    expect(limitBackAt(budget({ percent: 0, resetsAt: null }))).toBeNull();
    expect(waitingForLimitLabel(budget({ percent: 0, resetsAt: null, exhausted: true }))).toContain(
      "when the limit resets",
    );
  });
});
