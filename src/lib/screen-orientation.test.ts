import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  currentOrientation,
  manifestOrientation,
  plistOrientation,
  setManifestOrientation,
  setPlistOrientation,
} from "./screen-orientation";

// The native files of a real game (Exodus Survivors), as Capacitor and the console made them.
const plist = readFileSync(join(import.meta.dir, "fixtures/capacitor-Info.plist"), "utf8");
const manifest = readFileSync(
  join(import.meta.dir, "fixtures/capacitor-AndroidManifest.xml"),
  "utf8",
);

function arrayAfter(xml: string, key: string) {
  const m = new RegExp(`<key>${key.replace("~", "~")}</key>\\s*<array>([\\s\\S]*?)</array>`).exec(
    xml,
  );
  return m ? [...m[1].matchAll(/<string>([^<]*)<\/string>/g)].map((v) => v[1]) : null;
}

describe("iOS Info.plist", () => {
  test("a new Capacitor game turns with the phone", () => {
    expect(plistOrientation(plist)).toBe("any");
  });

  test("landscape only: sideways on iPhone and iPad, and full screen on iPad", () => {
    const out = setPlistOrientation(plist, "landscape");
    expect(plistOrientation(out)).toBe("landscape");
    expect(arrayAfter(out, "UISupportedInterfaceOrientations")).toEqual([
      "UIInterfaceOrientationLandscapeLeft",
      "UIInterfaceOrientationLandscapeRight",
    ]);
    expect(arrayAfter(out, "UISupportedInterfaceOrientations~ipad")).toEqual([
      "UIInterfaceOrientationLandscapeLeft",
      "UIInterfaceOrientationLandscapeRight",
    ]);
    expect(out).toMatch(/<key>UIRequiresFullScreen<\/key>\s*<true\/>/);
  });

  test("everything else in the file stays as it was", () => {
    const out = setPlistOrientation(plist, "landscape");
    for (const key of ["CFBundleDisplayName", "UISceneConfigurations", "UILaunchStoryboardName"]) {
      expect(out).toContain(`<key>${key}</key>`);
    }
    expect(out.trimEnd().endsWith("</plist>")).toBe(true);
    expect(out.match(/<key>UISupportedInterfaceOrientations<\/key>/g)).toHaveLength(1);
  });

  test("changing it twice gives the same file, and back to any is the original", () => {
    const once = setPlistOrientation(plist, "landscape");
    expect(setPlistOrientation(once, "landscape")).toBe(once);
    expect(setPlistOrientation(once, "any")).toBe(plist);
  });

  test("portrait only", () => {
    const out = setPlistOrientation(plist, "portrait");
    expect(plistOrientation(out)).toBe("portrait");
    expect(out.match(/<key>UIRequiresFullScreen<\/key>/g)).toHaveLength(1);
  });

  test("a combination the console doesn't offer reads as other", () => {
    const odd = plist.replace(
      "<string>UIInterfaceOrientationPortrait</string>",
      "<string>UIInterfaceOrientationPortraitUpsideDown</string>",
    );
    expect(plistOrientation(odd)).toBe("other");
  });
});

describe("Android manifest", () => {
  test("a new Capacitor game turns with the phone", () => {
    expect(manifestOrientation(manifest)).toBe("any");
  });

  test("landscape only locks the MainActivity sideways, either way up", () => {
    const out = setManifestOrientation(manifest, "landscape");
    expect(manifestOrientation(out)).toBe("landscape");
    expect(out).toContain('android:screenOrientation="sensorLandscape"');
    expect(out.match(/android:screenOrientation/g)).toHaveLength(1);
  });

  test("changing it twice gives the same file, and back to any is the original", () => {
    const once = setManifestOrientation(manifest, "landscape");
    expect(setManifestOrientation(once, "landscape")).toBe(once);
    expect(setManifestOrientation(setManifestOrientation(once, "portrait"), "any")).toBe(manifest);
  });

  test("a manifest with no activity can't be changed", () => {
    expect(() => setManifestOrientation("<manifest></manifest>", "landscape")).toThrow();
  });
});

describe("currentOrientation", () => {
  const landscapePlist = setPlistOrientation(plist, "landscape");
  const landscapeManifest = setManifestOrientation(manifest, "landscape");

  test("both platforms agree", () => {
    expect(currentOrientation(landscapePlist, landscapeManifest)).toBe("landscape");
    expect(currentOrientation(plist, manifest)).toBe("any");
  });

  test("a game on one platform only", () => {
    expect(currentOrientation(null, landscapeManifest)).toBe("landscape");
    expect(currentOrientation(landscapePlist, null)).toBe("landscape");
  });

  test("iOS and Android differ", () => {
    expect(currentOrientation(landscapePlist, manifest)).toBe("mixed");
  });

  test("not set up as a phone app", () => {
    expect(currentOrientation(null, null)).toBeNull();
  });
});
