import { access, sources, permissions as sourcePermissions } from "./access.js";
import {
  actionArgKeys,
  diagnosticChecks,
  diagnosticStyles,
  recordTypes,
  subcommands,
  separateBatchActions,
  fail,
  type Args,
  type Browser,
} from "./protocol.js";

// Actions Firefox extensions cannot perform, with the reason reported to callers.
export const unavailable: Record<string, string> = {
  save_as_pdf: "tabs.saveAsPDF opens a save dialog and returns no PDF bytes",
  dialog: "extensions cannot answer alert, confirm or prompt dialogs",
  drag: "extension pointer events are untrusted and do not start HTML drag and drop",
  mouse: "extension pointer events are untrusted; low-level mouse input needs browser input",
  console: "extensions cannot observe page console messages",
  cdp: "Firefox has no Chrome DevTools Protocol",
  cdp_attach: "Firefox has no Chrome DevTools Protocol",
  cdp_detach: "Firefox has no Chrome DevTools Protocol",
  list_targets: "Firefox has no Chrome DevTools Protocol targets",
  artifact_read: "Firefox actions return no artifact streams",
  artifact_close: "Firefox actions return no artifact streams",
};

const required: Record<string, string[]> = {
  migration: ["cmd"],
  local_bookmarks: ["cmd"],
  diagnose: ["selector"],
  watch: ["cmd"],
  tabs: ["cmd"],
  downloads: ["cmd"],
  workspace: ["cmd"],
  inbox: ["cmd"],
  bookmarks: ["cmd"],
  search: ["sources", "query"],
  search_detail: ["source", "searchRef"],
  evaluate: ["code"],
  find: ["query"],
  download: ["url"],
  key_type: ["text"],
  find_tab: ["url"],
  switch_tab: ["tabId"],
  fill: ["selector", "value"],
  select_option: ["selector", "value"],
  check: ["selector"],
  uncheck: ["selector"],
  hover: ["selector"],
  focus: ["selector"],
  drag: ["from", "to"],
  locate: ["value"],
  cdp: ["method"],
  batch: ["steps"],
  keyboard: ["cmd"],
  mouse: ["cmd"],
  upload: ["selector", "files"],
};
const siteAccess = new Set(["borrow_tab", "cookies", "emulate", "screenshot"]);
const numbers = new Set([
  "lastAccessedBefore",
  "x",
  "y",
  "amount",
  "deviceScaleFactor",
  "latitude",
  "longitude",
  "scale",
]);
const integers = new Set([
  "intervalMinutes",
  "retention",
  "fromRevision",
  "toRevision",
  "depth",
  "days",
  "minDays",
  "limit",
  "tab",
  "tabId",
  "offset",
  "pageSize",
  "quality",
  "contextId",
  "nth",
  "width",
  "height",
  "maxDepth",
  "maxLines",
  "maxChars",
  "ms",
  "timeoutMs",
]);
const booleans = new Set([
  "external",
  "muted",
  "includeHistory",
  "foldersOnly",
  "paths",
  "fullUrls",
  "environment",
  "newTab",
  "active",
  "fullPage",
  "landscape",
  "print_background",
  "accept",
  "mobile",
  "offline",
  "diff",
  "interactive",
  "compact",
]);
function property(key: string, commands?: string[]) {
  if (key === "categories")
    return { type: "array", items: { enum: ["bookmarks"] }, minItems: 1, maxItems: 1 };
  if (key === "folders")
    return {
      type: "array",
      items: {
        type: "object",
        properties: { from: { type: "string" }, to: { type: "string" } },
        required: ["from", "to"],
      },
      minItems: 1,
      maxItems: 1,
    };
  if (key === "checks" || key === "properties")
    return {
      type: "array",
      items: { enum: key === "checks" ? diagnosticChecks : diagnosticStyles },
    };
  if (key === "revision" && commands?.includes("events")) return { type: "integer" };
  if (key === "type") return { enum: recordTypes };
  if (key === "fields") return { type: "array", items: { type: "string" } };
  if (key === "operation" && commands?.includes("inspect")) return { enum: ["mute"] };
  if (key === "tabIds") return { type: "array", items: { type: "integer" } };
  if (key === "revision" && commands?.includes("restore")) return { type: "integer" };
  if (key === "cmd" && commands) return { enum: commands };
  if (key === "idle") return { type: ["boolean", "number"] };
  if (["steps", "keep", "close", "files", "sources", "excludeHosts", "edits"].includes(key))
    return { type: "array" };
  if (["data", "params", "zen", "decisions"].includes(key)) return { type: "object" };
  if (numbers.has(key)) return { type: "number" };
  if (integers.has(key)) return { type: "integer" };
  return { type: booleans.has(key) ? "boolean" : "string" };
}
const internal = new Set([
  "cdp_attach",
  "cdp_detach",
  "artifact_read",
  "artifact_close",
  "list_targets",
]);
const sessionActions = new Set([
  "tabs",
  "workspace",
  "inbox",
  "navigate",
  "window_new",
  "borrow_tab",
  "find_tab",
  "switch_tab",
  "list_tabs",
  "close_session",
  "release_tabs",
  "preset",
  "batch",
]);

function bounded<T extends object>(value: T, kib: number): T {
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > kib * 1024)
    fail("result_too_large", "narrow the capability query");
  return value;
}

export async function capabilities(browser: Browser, args: Args = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args))
    fail("invalid_args", "expected an object");
  const { action } = args;
  if (
    Object.keys(args).some((k) => k !== "action") ||
    (action !== undefined &&
      (typeof action !== "string" || !/^[a-z][a-z0-9_]{0,63}$/u.test(action)))
  )
    fail("invalid_args", "expected an optional action name");
  const firefox = browser === "firefox";
  const search =
    !action || ["search", "search_detail", "bookmark_suggestions"].includes(action)
      ? await Promise.all(
          sources.map(async (source) => ({
            source,
            state: await access(source),
            permission: sourcePermissions[source],
          })),
        )
      : [];
  const bookmarkAccess =
    !action || action === "bookmarks" || action === "local_bookmarks" || action === "migration"
      ? await access("bookmarks")
      : "disabled";
  const local = bookmarkAccess === "available" ? await access("localFiles") : bookmarkAccess;
  const comparison = bookmarkAccess === "available" ? await access("migration") : bookmarkAccess;
  const editing = bookmarkAccess === "available" ? await access("editBookmarks") : bookmarkAccess;
  const spaces = !action || action === "workspace" ? await access("workspaces") : "disabled";
  const watch = !action || action === "watch" ? await access("pageWatch") : "disabled";
  const controls = !action || action === "tabs" ? await access("taskTabs") : "disabled";
  const records = !action || action === "downloads" ? await access("downloadRecords") : "disabled";
  const sync = editing === "available" ? await access("syncBookmarks") : editing;
  const suggestions =
    !action || action === "bookmark_suggestions" ? await access("suggestions") : "disabled";
  const files =
    !firefox && (!action || action === "upload")
      ? await chrome.extension.isAllowedFileSchemeAccess()
      : true;
  const scripts =
    firefox && (!action || action === "evaluate" || action === "wait")
      ? await chrome.permissions.contains({ permissions: ["userScripts"] })
      : true;
  const sites =
    firefox && (!action || siteAccess.has(action) || action === "network")
      ? await chrome.permissions.contains({ origins: ["<all_urls>"] })
      : true;
  function state(name: string) {
    if (name === "migration") return comparison;
    if (name === "local_bookmarks") return local;
    if (name === "watch") return watch;
    if (name === "tabs") return controls;
    if (name === "downloads") return records;
    if (name === "workspace") return spaces;
    if (name === "bookmarks") return bookmarkAccess;
    if (name === "search" || name === "search_detail") {
      if (search.some((row) => row.state === "available")) return "available";
      return search.some((row) => row.state === "needs_permission")
        ? "needs_permission"
        : "disabled";
    }
    if (name === "bookmark_suggestions")
      return suggestions === "available"
        ? (search.find(
            (row) =>
              (row.source === "history" || row.source === "bookmarks") && row.state !== "available",
          )?.state ?? "available")
        : suggestions;
    if (
      !Object.hasOwn(actionArgKeys, name) ||
      internal.has(name) ||
      (firefox && Object.hasOwn(unavailable, name))
    )
      return "unsupported";
    if (
      (name === "upload" && !files) ||
      (name === "evaluate" && !scripts) ||
      (siteAccess.has(name) && !sites)
    )
      return "needs_permission";
    return "available";
  }
  const header = { browser, revision: 1 };
  if (!action)
    return bounded(
      {
        ...header,
        actions: Object.keys(actionArgKeys)
          .filter((k) => !internal.has(k))
          .map((name) => ({ action: name, state: state(name) })),
      },
      64,
    );
  const info = { ...header, action, state: state(action) };
  if (info.state === "unsupported") return info;
  const keys = actionArgKeys[action]!.filter(
    (k) =>
      !firefox ||
      (action === "emulate"
        ? ["tab", "tabId", "data"].includes(k)
        : action === "keyboard"
          ? !["key", "keys"].includes(k)
          : !(action === "evaluate" && k === "contextId")),
  );
  const choices: Record<string, readonly string[]> = subcommands;
  const commands = choices[action]?.filter(
    (cmd) =>
      !firefox ||
      (action === "keyboard" ? cmd === "insertText" : action !== "history" || cmd !== "list"),
  );
  const fields = firefox && action === "emulate" ? ["data"] : required[action];
  const permissions =
    action === "bookmarks" || action === "local_bookmarks" || action === "migration"
      ? ["bookmarks"]
      : !firefox && action === "upload"
        ? ["file_access"]
        : firefox && action === "evaluate"
          ? ["userScripts"]
          : firefox && siteAccess.has(action)
            ? ["<all_urls>"]
            : [];
  return bounded(
    {
      ...info,
      ...(search.length ? { sources: search } : {}),
      scope:
        search.length ||
        action === "bookmarks" ||
        action === "local_bookmarks" ||
        action === "migration" ||
        action === "downloads" ||
        action === "watch"
          ? "profile"
          : sessionActions.has(action)
            ? "session"
            : action === "close_tab"
              ? "owned_tab"
              : "held_tab",
      batch: !separateBatchActions.includes(action),
      permissions,
      argumentPermissions:
        firefox && action === "wait"
          ? { expression: { state: state("evaluate"), permissions: ["userScripts"] } }
          : undefined,
      subcommands: commands?.map((cmd) => {
        const needsSites = firefox && action === "network" && cmd === "start";
        return {
          cmd,
          state:
            action === "local_bookmarks" && local === "available" && cmd === "apply"
              ? editing
              : action === "bookmarks" && ["sync_preview", "sync_apply"].includes(cmd)
                ? sync
                : action === "bookmarks" && ["apply", "preview"].includes(cmd)
                  ? editing
                  : needsSites && !sites
                    ? "needs_permission"
                    : info.state,
          permissions: needsSites ? ["<all_urls>"] : permissions,
        };
      }),
      args: {
        type: "object",
        properties: Object.fromEntries(keys.map((k) => [k, property(k, commands)])),
        ...(fields ? { required: fields } : {}),
      },
    },
    32,
  );
}
