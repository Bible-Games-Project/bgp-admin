#!/usr/bin/env node
// `play`: opens the game in a headless Chromium inside Claude's container, plays a few
// steps and saves screenshots Claude then looks at with its Read tool, so it can check a
// change itself instead of asking the person to try it in the preview. It serves a folder
// itself (the game's dist/ after the build, or an RPG Maker project as it is) on a local
// port, so it needs no Internet. Run `play --help` for how to use it.
//
// It can also be imported from a script of Claude's for anything the steps can't say:
//   import { openGame } from "/opt/bgp-agent/play.mjs";
//   const { page, close } = await openGame("dist");  // a Playwright page

import { createReadStream, existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const HELP = `play: open the game in a headless browser, play some steps and take screenshots.

  play <folder or http URL> [--size 1280x720] [--wait 3000] [--out /tmp/play] [--step "…"]…

  <folder>  served on a local port: the build's output for a web game (dist, after
            bun run build), or . for an RPG Maker project.
  --size    the window, in CSS pixels. A phone: --size 390x844 (also turns on touch).
  --wait    milliseconds to wait after the page loads, before the steps (default 3000).
  --out     where the screenshots go (default /tmp/play).
  --step    one action, in order; repeat it for more:
              "click 640 360"        click at x y (CSS pixels, from the top left)
              "click text=Start"     click an element (a Playwright selector)
              "press Enter"          a key (Enter, Space, Escape, ArrowDown, z, x…);
              "press ArrowDown 3"    …pressed 3 times
              "hold ArrowRight 800"  hold a key down for 800 ms (walking)
              "type hello"           type text
              "wait 1000"            wait 1000 ms
              "shot title"           save a screenshot as title.png
              "eval <js>"            run JavaScript in the page and print the result
  A screenshot is always saved at the start (start.png) and at the end (end.png).

  It prints the browser console's errors and warnings, uncaught errors and files that
  failed to load: read them, they are often the bug. Look at the screenshots with Read.
`;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

/** The file a request path stands for inside `root`, or null if it would leave it. */
export function fileFor(root, urlPath) {
  let path;
  try {
    path = decodeURIComponent(String(urlPath).split("?")[0].split("#")[0]);
  } catch {
    return null;
  }
  const base = resolve(root);
  const file = normalize(join(base, path));
  if (file !== base && !file.startsWith(base + sep)) return null;
  return file;
}

/**
 * Serves `root` on 127.0.0.1 at a free port. A path with no file and no extension gets
 * index.html, as single-page games expect (their routes are not files).
 */
export function serveFolder(root) {
  const server = createServer((req, res) => {
    let file = fileFor(root, req.url ?? "/");
    if (!file) {
      res.writeHead(403).end();
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file) && !extname(file)) file = join(resolve(root), "index.html");
    if (!existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    createReadStream(file).pipe(res);
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () =>
      done({
        url: `http://127.0.0.1:${server.address().port}/`,
        close: () => new Promise((closed) => server.close(() => closed())),
      }),
    );
  });
}

/** Chromium's switches for a container: no GPU, a small /dev/shm, the container as sandbox. */
export const CHROMIUM_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--autoplay-policy=no-user-gesture-required",
  "--mute-audio",
  "--no-first-run",
  "--no-default-browser-check",
];

export function chromiumPath() {
  return process.env.CHROMIUM_PATH ?? "/usr/bin/chromium";
}

/** A size "1280x720" as { width, height }, or null. */
export function parseSize(text) {
  const match = /^(\d{2,5})x(\d{2,5})$/.exec(String(text ?? "").trim());
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

/** One --step as { action, ... }; throws with a readable reason when it can't be read. */
export function parseStep(text) {
  const line = String(text ?? "").trim();
  const [word, ...rest] = line.split(/\s+/);
  const tail = line.slice(word.length).trim();
  const number = (value, what) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error(`"${line}": ${what} should be a number`);
    return n;
  };
  switch (word) {
    case "click":
      if (rest.length === 2 && rest.every((v) => /^\d+(\.\d+)?$/.test(v)))
        return { action: "click", x: Number(rest[0]), y: Number(rest[1]) };
      if (!tail) throw new Error(`"${line}": say where (x y, or a selector like text=Start)`);
      return { action: "click", selector: tail };
    case "press":
      if (!rest[0]) throw new Error(`"${line}": say which key`);
      return { action: "press", key: rest[0], times: rest[1] ? number(rest[1], "the count") : 1 };
    case "hold":
      if (!rest[0]) throw new Error(`"${line}": say which key`);
      return { action: "hold", key: rest[0], ms: rest[1] ? number(rest[1], "the time") : 500 };
    case "type":
      return { action: "type", text: tail };
    case "wait":
      return { action: "wait", ms: number(rest[0] ?? 1000, "the time") };
    case "shot":
      return { action: "shot", name: (tail || "shot").replace(/[^\w.-]+/g, "-") };
    case "eval":
      if (!tail) throw new Error(`"${line}": say what to run`);
      return { action: "eval", code: tail };
    default:
      throw new Error(`"${line}": unknown step (click, press, hold, type, wait, shot, eval)`);
  }
}

/** The command line as { target, size, wait, out, steps, help }. */
export function parseArgs(argv) {
  const options = {
    target: null,
    size: { width: 1280, height: 720 },
    wait: 3000,
    out: "/tmp/play",
    steps: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--size") {
      const size = parseSize(value());
      if (!size) throw new Error("--size is width x height, like 1280x720");
      options.size = size;
    } else if (arg === "--wait") options.wait = Number(value()) || 0;
    else if (arg === "--out") options.out = value();
    else if (arg === "--step") options.steps.push(parseStep(value()));
    else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`);
    else if (options.target)
      throw new Error(`only one folder or URL (got ${options.target} and ${arg})`);
    else options.target = arg;
  }
  return options;
}

/**
 * Opens `target` (a folder, served locally, or an http URL) in headless Chromium.
 * `log` gets every console error or warning, uncaught error and failed request.
 */
export async function openGame(
  target,
  { size = { width: 1280, height: 720 }, log = () => {} } = {},
) {
  const { chromium } = await import("playwright-core");
  const local = !/^https?:\/\//.test(target);
  if (local && !existsSync(join(target, "index.html")))
    throw new Error(
      `${target} has no index.html. A web game: run bun run build and play dist. An RPG Maker project: play .`,
    );
  const served = local ? await serveFolder(target) : null;
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  const browser = await chromium.launch({
    executablePath: chromiumPath(),
    args: [...CHROMIUM_ARGS, ...(local || !proxy ? ["--no-proxy-server"] : [])],
    ...(!local && proxy ? { proxy: { server: proxy } } : {}),
  });
  const phone = size.width < 600;
  const context = await browser.newContext({ viewport: size, hasTouch: phone, isMobile: phone });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      log(`console ${message.type()}: ${message.text()}`);
  });
  page.on("pageerror", (error) => log(`uncaught error: ${error.stack ?? error.message}`));
  page.on("requestfailed", (request) =>
    log(`failed to load: ${request.url()} (${request.failure()?.errorText ?? "?"})`),
  );
  page.on("response", (response) => {
    if (response.status() >= 400)
      log(`failed to load: ${response.url()} (HTTP ${response.status()})`);
  });
  await page.goto(served?.url ?? target, { waitUntil: "load", timeout: 60_000 });
  return {
    page,
    url: served?.url ?? target,
    close: async () => {
      await browser.close().catch(() => {});
      await served?.close();
    },
  };
}

async function runStep(page, step, out, print) {
  switch (step.action) {
    case "click":
      if (step.selector) await page.click(step.selector, { timeout: 10_000 });
      else await page.mouse.click(step.x, step.y);
      break;
    case "press":
      // Held for a moment: games read the keys once a frame (RPG Maker too), and a key
      // that goes down and up between two frames is never seen
      for (let n = 0; n < step.times; n++) {
        await page.keyboard.down(step.key);
        await page.waitForTimeout(100);
        await page.keyboard.up(step.key);
        await page.waitForTimeout(150);
      }
      break;
    case "hold":
      await page.keyboard.down(step.key);
      await page.waitForTimeout(step.ms);
      await page.keyboard.up(step.key);
      break;
    case "type":
      await page.keyboard.type(step.text, { delay: 50 });
      break;
    case "wait":
      await page.waitForTimeout(step.ms);
      break;
    case "shot":
      await shot(page, out, step.name, print);
      break;
    case "eval": {
      const result = await page.evaluate(step.code);
      print(`eval: ${JSON.stringify(result) ?? "undefined"}`);
      break;
    }
  }
}

async function shot(page, out, name, print) {
  const file = join(out, `${name}.png`);
  await page.screenshot({ path: file });
  print(`screenshot: ${file}`);
}

export async function main(argv, print = console.log) {
  const options = parseArgs(argv);
  if (options.help || !options.target) {
    print(HELP);
    return options.help ? 0 : 2;
  }
  mkdirSync(options.out, { recursive: true });
  const problems = [];
  const game = await openGame(options.target, {
    size: options.size,
    log: (line) => problems.push(line),
  });
  let code = 0;
  try {
    print(`opened ${game.url} at ${options.size.width}x${options.size.height}`);
    await game.page.waitForTimeout(options.wait);
    await shot(game.page, options.out, "start", print);
    for (const step of options.steps) {
      try {
        await runStep(game.page, step, options.out, print);
      } catch (error) {
        print(`step failed (${JSON.stringify(step)}): ${error.message.split("\n")[0]}`);
        code = 1;
        break;
      }
    }
    await shot(game.page, options.out, "end", print);
  } finally {
    await game.close();
  }
  const reported = [...new Set(problems)];
  print(
    reported.length
      ? `\nWhat the page reported (${reported.length}${reported.length > 50 ? ", the first 50" : ""}):\n${reported
          .slice(0, 50)
          .map((line) => `- ${line}`)
          .join("\n")}`
      : "\nThe page reported no errors.",
  );
  return code;
}

// Run as a command (also through the /usr/local/bin/play link), not when imported
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`play: ${error.message}`);
      process.exit(1);
    },
  );
}
