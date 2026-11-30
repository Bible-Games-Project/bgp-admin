/**
 * The checks the RPG Maker preview runs before it deploys, written to a file by the
 * workflow: every data/*.json must parse (the game stops on a broken map or event) and
 * every script must be valid JavaScript. They stand in for the build of a web game.
 */
export const RPGMAKER_CHECK_SCRIPT = [
  'const fs = require("fs");',
  'const path = require("path");',
  'const { execFileSync } = require("child_process");',
  "let bad = 0;",
  "const list = (dir, ext) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(ext)).map((f) => path.join(dir, f)) : []);",
  'for (const file of list("data", ".json")) {',
  "  try {",
  '    JSON.parse(fs.readFileSync(file, "utf8"));',
  "  } catch (e) {",
  '    console.log("::error file=" + file + "::" + file + " is not valid JSON: " + e.message);',
  "    bad++;",
  "  }",
  "}",
  'for (const file of [...list("js", ".js"), ...list("js/plugins", ".js")]) {',
  "  try {",
  '    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });',
  "  } catch (e) {",
  '    console.log("::error file=" + file + "::" + String(e.stderr).trim().split("\\n").slice(0, 5).join(" "));',
  "    bad++;",
  "  }",
  "}",
  'if (!fs.existsSync("index.html")) {',
  '  console.log("::error::index.html is missing, so there is no game to play");',
  "  bad++;",
  "}",
  'console.log(bad ? bad + " problem(s) found" : "The game\'s data and scripts are fine");',
  "process.exit(bad ? 1 : 0);",
];
