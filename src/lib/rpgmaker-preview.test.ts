import { describe, expect, it, mock } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import yaml from "js-yaml";

// github.functions imports the agent docs, which only load under Vite.
mock.module("@/lib/agent-docs.server", () => ({ commitAgentDocs: async () => [] }));

const { buildRpgMakerPreviewWorkflowYaml, previewWorkflowYamlFor, buildPreviewDeployWorkflowYaml } =
  await import("@/lib/github.functions");

type Step = { name?: string; run?: string; env?: Record<string, string> };
const steps = () =>
  (yaml.load(buildRpgMakerPreviewWorkflowYaml()) as { jobs: { preview: { steps: Step[] } } }).jobs
    .preview.steps;
const step = (name: string) => steps().find((s) => s.name === name)!;

/** The check script exactly as the workflow writes it, from its Build step. */
function checkScript() {
  const run = step("Build").run!;
  return run.slice(run.indexOf("\n") + 1, run.indexOf("\nCHECK\n"));
}

function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "rpg-"));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  writeFileSync(join(dir, "check.cjs"), checkScript());
  return spawnSync("node", ["check.cjs"], {
    cwd: dir,
    encoding: "utf8",
  });
}

describe("RPG Maker preview workflow", () => {
  it("is valid YAML that checks, then deploys to the game's Pages project", () => {
    const names = steps()
      .map((s) => s.name)
      .filter(Boolean);
    expect(names).toEqual(["Build", "Deploy to Cloudflare Pages"]);
    const deploy = step("Deploy to Cloudflare Pages");
    expect(deploy.env!.PROJECT).toBe("bgp-${{ github.event.repository.name }}");
    expect(deploy.run).toContain('pages deploy "$RUNNER_TEMP/site"');
    expect(step("Build").run).toContain("--exclude .git");
  });

  it("is the workflow an RPG Maker game gets, and only it", () => {
    expect(previewWorkflowYamlFor("rpgmaker")).toBe(buildRpgMakerPreviewWorkflowYaml());
    expect(previewWorkflowYamlFor(null)).toBe(buildPreviewDeployWorkflowYaml());
  });

  it("passes a sound project", () => {
    const r = project({
      "index.html": "<html></html>",
      "data/System.json": '{"gameTitle":"x"}',
      "data/Map001.json": '{"events":[null]}',
      "js/main.js": "var a = 1;",
      "js/plugins/Hello.js": "(() => {})();",
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("fine");
  });

  it("fails on a broken map or script, naming the file", () => {
    const r = project({
      "index.html": "<html></html>",
      "data/Map002.json": '{"events":[null,]}',
      "js/plugins/Broken.js": "function (",
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("::error file=data/Map002.json::");
    expect(r.stdout).toContain("::error file=js/plugins/Broken.js::");
  });
});
