import { fail, stringArg, type Args, type Json } from "../protocol.js";

// Contract between the Firefox background and page.js, which runs in the
// ISOLATED world of each targeted document and works on the DOM only.
export type PageFile = { name: string; mimeType: string; data: string };
export type PageArgs = Omit<Args, "files"> & { files?: PageFile[] };
export type PageFailure = { ok: false; code: string; message: string };
export type PageResult = { ok: true; value: Json } | PageFailure;
export type PageEntry = (op: string, args: PageArgs, owner?: string) => Promise<PageResult>;

// The key combinations that send_keys performs in Firefox, with A read as a.
// The background refuses others before page.js runs; page.js checks again.
const sendKeysCombos = new Set([
  "Backspace",
  "Delete",
  "Enter",
  "Tab",
  "Shift+Tab",
  "Control+a",
  "Meta+a",
]);
export function sendKeysCombo(args: Pick<Args, "keys" | "key">): {
  key: string;
  modifiers: string[];
  combo: string;
} {
  const keys = stringArg(args.keys ?? args.key, "keys");
  const parts = keys.split("+");
  const last = parts.at(-1) ?? "";
  const key = last === "A" ? "a" : last;
  const modifiers = parts.slice(0, -1);
  const combo = [...modifiers, key].join("+");
  if (!sendKeysCombos.has(combo))
    fail("unsupported", "send_keys " + keys + " is not available in Firefox");
  return { key, modifiers, combo };
}

declare global {
  // Installed by page.js once per document.
  var __omwPage: PageEntry | undefined;
}
