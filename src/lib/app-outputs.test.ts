import { describe, expect, it, mock } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appOutputs, iosBundleIdOf } from "@/lib/app-outputs";
import { runTarget } from "@/lib/deploy-run-target";

// capacitor.functions imports github.functions, which imports the agent docs (Vite only).
mock.module("@/lib/agent-docs.server", () => ({ commitAgentDocs: async () => [] }));

const here = dirname(new URL(import.meta.url).pathname);
const djg = {
  bundle_id: "com.biblegamesproject.pro",
  name: "Didactic Jesus Game",
  github_owner: "Bible-Games-Project",
  github_repo: "didactic-jesus-game-android",
};

describe("app outputs", () => {
  it("knows Didactic Jesus Game's four releases, whatever the repo's case", () => {
    const o = appOutputs({
      github_owner: "bible-games-project",
      github_repo: "Didactic-Jesus-Game-Android",
    });
    expect(o.iosBundleId).toBe("com.biblegamesproject.didacticjesusgame.pro");
    expect(o.androidDemo?.packageName).toBe("com.biblegamesproject.didacticjesusgame");
    expect(o.androidDemo?.buildEnv).toEqual({ BGP_DEMO: "1" });
    expect(o.steamAppId).toBe(2138140);
  });

  it("leaves every other game as it was", () => {
    const eden = {
      bundle_id: "com.biblegames.eden",
      github_owner: "Bible-Games-Project",
      github_repo: "eden-choice-chronicles",
    };
    expect(appOutputs(eden)).toEqual({});
    expect(iosBundleIdOf(eden)).toBe("com.biblegames.eden");
    expect(appOutputs({ github_owner: null, github_repo: null })).toEqual({});
  });

  it("looks the iOS app up by its App Store bundle ID", () => {
    expect(iosBundleIdOf(djg)).toBe("com.biblegamesproject.didacticjesusgame.pro");
  });
});

describe("deploy.yml of a game with a demo app", () => {
  it("submits iOS under the App Store bundle ID and builds the demo as another Play app", async () => {
    const { deployWorkflowFor } = await import("@/lib/capacitor.functions");
    const yaml = deployWorkflowFor(djg);
    expect(yaml).toContain('bundle-identifier: "com.biblegamesproject.didacticjesusgame.pro"');
    // The full game keeps its package.
    expect(yaml).toContain("      package-name: com.biblegamesproject.pro\n");
    expect(yaml).toContain("deploy_android_demo:");
    expect(yaml).toContain("  android-demo:");
    expect(yaml).toContain("      package-name: com.biblegamesproject.didacticjesusgame\n");
    expect(yaml).toContain("      application-id: com.biblegamesproject.didacticjesusgame\n");
    expect(yaml).toContain('      build-env: "BGP_DEMO=1"');
    expect(yaml).toContain("ANDROID_KEYSTORE: ${{ secrets.DEMO_ANDROID_KEYSTORE }}");
    expect(yaml).toContain("android-demo-result: ${{ needs.android-demo.result }}");
    expect(yaml).toContain("needs: [ios, android, android-demo]");
  });

  it("never ships the demo on a push or a merged pull request", async () => {
    const { deployWorkflowFor } = await import("@/lib/capacitor.functions");
    const yaml = deployWorkflowFor(djg);
    expect(yaml).toContain('demo=false; [ "$EVENT" = "workflow_dispatch" ] && demo=$ASKED_DEMO');
  });

  it("is unchanged for a game without extra releases", async () => {
    const { deployWorkflowFor } = await import("@/lib/capacitor.functions");
    const yaml = deployWorkflowFor({
      ...djg,
      github_repo: "eden-choice-chronicles",
      bundle_id: "com.biblegames.eden",
    });
    expect(yaml).not.toContain("demo");
    expect(yaml).toContain('bundle-identifier: "com.biblegames.eden"');
    expect(yaml).toContain("needs: [ios, android]");
  });
});

describe("reusable workflows take the new inputs", () => {
  const read = (f: string) => readFileSync(join(here, "../../.github/workflows", f), "utf8");

  it("deploy-android.yml sets build variables, another app ID and another name", () => {
    const wf = read("deploy-android.yml");
    for (const input of ["build-env:", "application-id:", "app-label:"])
      expect(wf).toContain(input);
    // The variables must be in place before the game's own build runs.
    expect(wf.indexOf("- name: Set the build variables")).toBeLessThan(
      wf.indexOf("- name: Build web assets"),
    );
    // And the app ID after cap sync, which would otherwise not care, but before Gradle.
    const patch = wf.indexOf("- name: Use the app ID and name of this release");
    expect(patch).toBeGreaterThan(wf.indexOf("- name: Sync Capacitor (Android)"));
    expect(patch).toBeLessThan(wf.indexOf("- name: Build Android Release AAB"));
  });

  it("deploy-ios.yml builds under the bundle ID it is given", () => {
    const wf = read("deploy-ios.yml");
    expect(wf).toContain(
      "BUNDLE_IDENTIFIER: ${{ inputs.bundle-identifier }}\n\n      - name: Write App Store Connect API key",
    );
    expect(wf).toContain("/([ \\t]+PRODUCT_BUNDLE_IDENTIFIER = )[^;]+;/g");
  });

  it("notify-telegram.yml lists the demo and counts its failure", () => {
    const wf = read("notify-telegram.yml");
    expect(wf).toContain("android-demo-result:");
    expect(wf).toContain('add_platform "Android demo" "${ANDROID_DEMO_RESULT}"');
    expect(wf).toContain('[ "${ANDROID_DEMO_RESULT}" = "failure" ]');
  });
});

describe("Recent runs", () => {
  it("names the demo job's store", () => {
    const info = runTarget("workflow_dispatch", [
      {
        name: "android-demo / Build & Deploy Android (testing)",
        status: "completed",
        conclusion: "success",
      },
      { name: "ios / Build & Deploy iOS (testing)", status: "completed", conclusion: "success" },
      { name: "android", status: "completed", conclusion: "skipped" },
    ]);
    expect(info).toEqual({ target: "testing", platforms: ["iOS", "Android demo"] });
  });
});
