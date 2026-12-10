/**
 * Which way a phone app can be held. The console keeps it in the game's native files,
 * which it manages (games never edit ios/ or android/ themselves):
 *
 * - iOS: UISupportedInterfaceOrientations (iPhone) and ~ipad in ios/App/App/Info.plist.
 *   A locked iPad app also needs UIRequiresFullScreen, or App Store Connect refuses the
 *   build (iPad multitasking asks for all four orientations).
 * - Android: android:screenOrientation on the MainActivity in AndroidManifest.xml.
 *   "sensorLandscape" keeps it sideways but lets the player flip it upside down.
 *
 * The game's own "rotate your device" notice only shows in portrait, so locking the app
 * sideways means players never see it. In a browser nothing can lock it (iPhone Safari
 * has no orientation lock), so the web version keeps its notice.
 */

export type ScreenOrientation = "landscape" | "portrait" | "any";

export const ORIENTATION_LABELS: Record<ScreenOrientation, string> = {
  landscape: "Landscape only",
  portrait: "Portrait only",
  any: "Turns with the phone",
};

export const INFO_PLIST_PATH = "ios/App/App/Info.plist";
export const ANDROID_MANIFEST_PATH = "android/app/src/main/AndroidManifest.xml";

const IOS: Record<ScreenOrientation, { iphone: string[]; ipad: string[] }> = {
  landscape: {
    iphone: ["UIInterfaceOrientationLandscapeLeft", "UIInterfaceOrientationLandscapeRight"],
    ipad: ["UIInterfaceOrientationLandscapeLeft", "UIInterfaceOrientationLandscapeRight"],
  },
  portrait: {
    iphone: ["UIInterfaceOrientationPortrait"],
    ipad: ["UIInterfaceOrientationPortrait", "UIInterfaceOrientationPortraitUpsideDown"],
  },
  // What a new Capacitor project has.
  any: {
    iphone: [
      "UIInterfaceOrientationPortrait",
      "UIInterfaceOrientationLandscapeLeft",
      "UIInterfaceOrientationLandscapeRight",
    ],
    ipad: [
      "UIInterfaceOrientationPortrait",
      "UIInterfaceOrientationPortraitUpsideDown",
      "UIInterfaceOrientationLandscapeLeft",
      "UIInterfaceOrientationLandscapeRight",
    ],
  },
};

const ANDROID: Record<ScreenOrientation, string | null> = {
  landscape: "sensorLandscape",
  portrait: "sensorPortrait",
  any: null,
};

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The <array> right after <key>name</key>, with the indentation of the key. */
function plistArray(plist: string, key: string) {
  const re = new RegExp(
    `([ \\t]*)<key>${escapeRegExp(key)}</key>\\s*<array>([\\s\\S]*?)</array>|([ \\t]*)<key>${escapeRegExp(key)}</key>\\s*<array\\s*/>`,
  );
  const m = re.exec(plist);
  if (!m) return null;
  const values = [...(m[2] ?? "").matchAll(/<string>([^<]*)<\/string>/g)].map((v) => v[1].trim());
  return { match: m[0], indent: m[1] ?? m[3] ?? "\t", index: m.index, values };
}

function renderArray(key: string, values: string[], indent: string) {
  const inner = indent + "\t";
  return [
    `${indent}<key>${key}</key>`,
    `${indent}<array>`,
    ...values.map((v) => `${inner}<string>${v}</string>`),
    `${indent}</array>`,
  ].join("\n");
}

function sameSet(a: string[], b: string[]) {
  return a.length === b.length && a.every((v) => b.includes(v));
}

/** The orientation an Info.plist allows on iPhone; "other" for a combination the console doesn't offer. */
export function plistOrientation(plist: string): ScreenOrientation | "other" {
  const iphone = plistArray(plist, "UISupportedInterfaceOrientations");
  if (!iphone) return "any"; // iOS allows every orientation when the key is missing
  const found = (Object.keys(IOS) as ScreenOrientation[]).find((o) =>
    sameSet(IOS[o].iphone, iphone.values),
  );
  return found ?? "other";
}

/** The top-level <dict> closing tag, where new keys go. */
function topDictEnd(plist: string) {
  const end = plist.lastIndexOf("</dict>");
  if (end < 0) throw new Error("Info.plist has no <dict>: it can't be changed safely.");
  return end;
}

function setPlistArray(plist: string, key: string, values: string[]) {
  const found = plistArray(plist, key);
  if (found) {
    return (
      plist.slice(0, found.index) +
      renderArray(key, values, found.indent) +
      plist.slice(found.index + found.match.length)
    );
  }
  const end = topDictEnd(plist);
  return plist.slice(0, end) + renderArray(key, values, "\t") + "\n" + plist.slice(end);
}

function setPlistBool(plist: string, key: string, value: boolean | null) {
  const re = new RegExp(`[ \\t]*<key>${escapeRegExp(key)}</key>\\s*<(true|false)\\s*/>\\n?`);
  const without = plist.replace(re, "");
  if (value === null) return without;
  const end = topDictEnd(without);
  return (
    without.slice(0, end) +
    `\t<key>${key}</key>\n\t<${value ? "true" : "false"}/>\n` +
    without.slice(end)
  );
}

/** Info.plist with the iPhone and iPad orientations for this choice. */
export function setPlistOrientation(plist: string, orientation: ScreenOrientation): string {
  let out = setPlistArray(plist, "UISupportedInterfaceOrientations", IOS[orientation].iphone);
  out = setPlistArray(out, "UISupportedInterfaceOrientations~ipad", IOS[orientation].ipad);
  return setPlistBool(out, "UIRequiresFullScreen", orientation === "any" ? null : true);
}

/** The opening tag of the MainActivity in an AndroidManifest.xml. */
function mainActivityTag(manifest: string) {
  const tags = [...manifest.matchAll(/<activity\b[^>]*>/g)];
  const main =
    tags.find((t) => /android:name="[^"]*MainActivity"/.test(t[0])) ??
    (tags.length === 1 ? tags[0] : undefined);
  if (!main)
    throw new Error("AndroidManifest.xml has no MainActivity: it can't be changed safely.");
  return { tag: main[0], index: main.index ?? 0 };
}

/** The orientation an AndroidManifest.xml locks the game to; "other" for a value the console doesn't offer. */
export function manifestOrientation(manifest: string): ScreenOrientation | "other" {
  const { tag } = mainActivityTag(manifest);
  const value = /android:screenOrientation="([^"]*)"/.exec(tag)?.[1];
  if (!value || value === "unspecified" || value === "fullSensor" || value === "sensor")
    return "any";
  if (["sensorLandscape", "landscape", "userLandscape", "reverseLandscape"].includes(value)) {
    return "landscape";
  }
  if (["sensorPortrait", "portrait", "userPortrait", "reversePortrait"].includes(value)) {
    return "portrait";
  }
  return "other";
}

/** AndroidManifest.xml with the MainActivity locked (or not) for this choice. */
export function setManifestOrientation(manifest: string, orientation: ScreenOrientation): string {
  const { tag, index } = mainActivityTag(manifest);
  const value = ANDROID[orientation];
  let next: string;
  if (/\s*android:screenOrientation="[^"]*"/.test(tag)) {
    next = value
      ? tag.replace(/android:screenOrientation="[^"]*"/, `android:screenOrientation="${value}"`)
      : tag.replace(/\s*android:screenOrientation="[^"]*"/, "");
  } else if (value) {
    // Same line layout as the other attributes: after android:name when it has its own line.
    const name = /(\n([ \t]*)android:name="[^"]*")/.exec(tag);
    next = name
      ? tag.replace(name[1], `${name[1]}\n${name[2]}android:screenOrientation="${value}"`)
      : tag.replace(/<activity\b/, `<activity android:screenOrientation="${value}"`);
  } else {
    next = tag;
  }
  return manifest.slice(0, index) + next + manifest.slice(index + tag.length);
}

/**
 * What the console shows for a game: the orientation both platforms agree on, "mixed"
 * when iOS and Android differ (or use a combination the console doesn't offer), or null
 * when the game has neither native project (not set up as a phone app).
 */
export function currentOrientation(
  plist: string | null,
  manifest: string | null,
): ScreenOrientation | "mixed" | null {
  const found = [
    plist === null ? null : plistOrientation(plist),
    manifest === null ? null : manifestOrientation(manifest),
  ].filter((o): o is ScreenOrientation | "other" => o !== null);
  if (found.length === 0) return null;
  if (found.some((o) => o === "other")) return "mixed";
  return found.every((o) => o === found[0]) ? (found[0] as ScreenOrientation) : "mixed";
}
