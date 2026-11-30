import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileFor, parseArgs, parseSize, parseStep, serveFolder } from "./play.mjs";

describe("play's command line", () => {
  test("steps read as actions", () => {
    expect(parseStep("click 640 360")).toEqual({ action: "click", x: 640, y: 360 });
    expect(parseStep("click text=New Game")).toEqual({
      action: "click",
      selector: "text=New Game",
    });
    expect(parseStep("press ArrowDown 3")).toEqual({ action: "press", key: "ArrowDown", times: 3 });
    expect(parseStep("press Enter")).toEqual({ action: "press", key: "Enter", times: 1 });
    expect(parseStep("hold ArrowRight 800")).toEqual({
      action: "hold",
      key: "ArrowRight",
      ms: 800,
    });
    expect(parseStep("type hello there")).toEqual({ action: "type", text: "hello there" });
    expect(parseStep("wait 250")).toEqual({ action: "wait", ms: 250 });
    expect(parseStep("shot after shop")).toEqual({ action: "shot", name: "after-shop" });
    expect(parseStep("eval $gameMap.mapId()")).toEqual({
      action: "eval",
      code: "$gameMap.mapId()",
    });
  });

  test("a step it can't read says why", () => {
    expect(() => parseStep("jump")).toThrow("unknown step");
    expect(() => parseStep("press")).toThrow("which key");
    expect(() => parseStep("wait soon")).toThrow("number");
  });

  test("options", () => {
    expect(parseSize("390x844")).toEqual({ width: 390, height: 844 });
    expect(parseSize("big")).toBeNull();
    const options = parseArgs([
      "dist",
      "--size",
      "390x844",
      "--wait",
      "500",
      "--step",
      "press Enter",
    ]);
    expect(options.target).toBe("dist");
    expect(options.size).toEqual({ width: 390, height: 844 });
    expect(options.wait).toBe(500);
    expect(options.steps).toEqual([{ action: "press", key: "Enter", times: 1 }]);
    expect(() => parseArgs(["a", "b"])).toThrow("only one");
    expect(() => parseArgs(["--size"])).toThrow("needs a value");
  });
});

describe("serving a folder", () => {
  test("never leaves the folder", () => {
    expect(fileFor("/game", "/data/Map001.json")).toBe("/game/data/Map001.json");
    expect(fileFor("/game", "/img/a%20b.png?x=1")).toBe("/game/img/a b.png");
    expect(fileFor("/game", "/../etc/passwd")).toBeNull();
    expect(fileFor("/game", "/%2e%2e/etc/passwd")).toBeNull();
    expect(fileFor("/game", "/%E0%A4%A")).toBeNull();
  });

  test("serves files, and index.html for a game's own routes", async () => {
    const root = mkdtempSync(join(tmpdir(), "play-"));
    mkdirSync(join(root, "data"));
    writeFileSync(join(root, "index.html"), "<p>game</p>");
    writeFileSync(join(root, "data", "System.json"), "{}");
    const served = await serveFolder(root);
    try {
      const json = await fetch(`${served.url}data/System.json`);
      expect(json.headers.get("content-type")).toContain("application/json");
      expect(await json.text()).toBe("{}");
      expect(await (await fetch(`${served.url}levels/3`)).text()).toBe("<p>game</p>");
      expect((await fetch(`${served.url}img/missing.png`)).status).toBe(404);
    } finally {
      await served.close();
    }
  });
});
