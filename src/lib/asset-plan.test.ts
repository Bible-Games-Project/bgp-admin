import { describe, expect, test } from "bun:test";
import { assetPlan } from "./asset-plan";

describe("assetPlan", () => {
  test("a phone app generates every icon and splash size", () => {
    expect(assetPlan("icon", true)).toBe("generate");
    expect(assetPlan("splash", true)).toBe("generate");
  });

  test("a repo with no Capacitor config (the website) only changes the console icon", () => {
    expect(assetPlan("icon", false)).toBe("console-icon-only");
  });

  test("a repo with no Capacitor config has no splash screen", () => {
    expect(assetPlan("splash", false)).toBe("no-splash");
  });
});
