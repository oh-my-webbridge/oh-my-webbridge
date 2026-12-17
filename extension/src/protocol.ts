export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export type Args = {
  reportId?: string;
  destination?: string;
  categories?: string[];
  folders?: { from: string; to: string }[];
  folderId?: string;
  inspectionId?: string;
  bookmarkId?: string;
  candidateId?: string;
  marker?: string;
  checks?: string[];
  properties?: string[];
  ready?: string;
  intervalMinutes?: number;
  retention?: number;
  fromRevision?: number;
  toRevision?: number;
  type?: string;
  external?: boolean;
  action?: string;
  id?: string;
  parentId?: string;
  foldersOnly?: boolean;
  fullUrls?: boolean;
  paths?: boolean;
  depth?: number;
  previewId?: string;
  peerProfile?: string;
  peerFolderId?: string;
  pairId?: string;
  revision?: string | number;
  tabIds?: number[];
  planId?: string;
  muted?: boolean;
  includeHistory?: boolean;
  operation?: string;
  fields?: string[];
  lastAccessedBefore?: number;
  decisions?: Record<string, "first" | "second">;
  edits?: {
    op: "create" | "rename" | "update" | "move" | "remove";
    id?: string;
    parentId?: string;
    index?: number;
    title?: string;
    url?: string;
    suggestionRef?: string;
  }[];
  sources?: string[];
  source?: string;
  limit?: number;
  cursor?: string;
  searchRef?: string;
  host?: string;
  start?: string;
  end?: string;
  days?: number;
  minDays?: number;
  excludeHosts?: string[];
  preset?: "anti-ad" | "zen" | "none";
  environment?: boolean;
  zen?: { images?: boolean; fonts?: boolean; css?: boolean; javascript?: boolean };
  url?: string;
  offset?: number;
  pageSize?: number;
  newTab?: boolean;
  group_title?: string;
  active?: boolean;
  tabId?: number;
  keep?: number[];
  close?: number[];
  tab?: number;
  selector?: string;
  value?: string;
  code?: string;
  method?: string;
  params?: JsonObject;
  sessionId?: string;
  format?: "png" | "jpeg";
  quality?: number;
  fullPage?: boolean;
  path?: string;
  // Absolute paths; the daemon sends Firefox the file contents instead.
  files?: string[] | { name: string; mimeType: string; data: string }[];
  paper_format?: string;
  landscape?: boolean;
  scale?: number;
  print_background?: boolean;
  cmd?: string;
  filter?: string;
  requestId?: string;
  handle?: string;
  query?: string;
  text?: string;
  keys?: string;
  key?: string;
  x?: number;
  y?: number;
  button?: "left" | "right" | "middle";
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  state?: "visible" | "hidden";
  from?: string;
  to?: string;
  accept?: boolean;
  promptText?: string;
  contextId?: number;
  by?: "role" | "text" | "label" | "placeholder" | "alt" | "title" | "testid" | "css" | "xpath";
  name?: string;
  property?: string;
  attribute?: string;
  nth?: number;
  kind?: "local" | "session";
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  mobile?: boolean;
  latitude?: number;
  longitude?: number;
  colorScheme?: "dark" | "light";
  offline?: boolean;
  filename?: string;
  frameId?: string;
  expression?: string;
  load?: "load" | "domcontentloaded";
  idle?: boolean | number;
  diff?: boolean;
  interactive?: boolean;
  compact?: boolean;
  maxDepth?: number;
  maxLines?: number;
  maxChars?: number;
  steps?: { action: string; args?: Args }[];
  data?: JsonObject;
  ms?: number;
  timeoutMs?: number;
};
export type Browser = "chrome" | "firefox";
// The first frame on /extension. sessions lists the session names the
// extension holds (at most 128) so the daemon can restore session routing.
export type Hello = {
  type: "hello";
  protocol: 1;
  browser: Browser;
  browserVersion?: string;
  discovery?: number;
  sessions: string[];
  filtersSha256?: string;
  adblock?: boolean;
};
export type Command = { action: string; session: string; args?: Args; timeoutMs?: number };
export type Request = {
  type: "request";
  id: string;
  command: Command;
  deadline: number;
  generation?: string;
  stage?: string;
};
// signal aborts when the request reaches its deadline or is cancelled. deadline
// is the request deadline in epoch milliseconds.
export type Budget = {
  tabCreated?: (tabId: number) => Promise<void>;
  signal: AbortSignal;
  check: () => void;
  deadline: number;
  generation?: string;
  stage?: string;
};
export type Fault = { code: string; message: string };
export function fail(code: string, message: string): never {
  throw { code, message } satisfies Fault;
}
export function fault(error: object | string | number | boolean | null | undefined): Fault {
  if (typeof error === "object" && error !== null && "code" in error && "message" in error) {
    return { code: String(error.code), message: String(error.message) };
  }
  return {
    code: "browser_error",
    message: error instanceof Error ? error.message : (JSON.stringify(error) ?? "browser error"),
  };
}

const tabTargetArgs = ["tabId", "tab"] as const;
const presetArgs = ["preset", "environment", "zen"] as const;
const snapshotArgs = [
  ...tabTargetArgs,
  "interactive",
  "compact",
  "maxDepth",
  "maxLines",
  "maxChars",
  "selector",
] as const;
const clickArgs = [...tabTargetArgs, "selector", "x", "y", "button"] as const;
const selectorOnlyArgs = [...tabTargetArgs, "selector"] as const;
const zenArgKeys = ["images", "fonts", "css", "javascript"] as const;

export const actionArgKeys: Record<string, readonly string[]> = {
  migration: [
    "cmd",
    "source",
    "destination",
    "categories",
    "folders",
    "pairId",
    "reportId",
    "offset",
  ],
  local_bookmarks: ["cmd", "folderId", "inspectionId", "bookmarkId", "candidateId"],
  diagnose: ["selector", "checks", "properties", "marker"],
  watch: [
    "cmd",
    "id",
    "url",
    "selector",
    "ready",
    "intervalMinutes",
    "retention",
    "previewId",
    "revision",
    "fromRevision",
    "toRevision",
  ],
  extract: ["type", "selector", "external", "limit", "cursor"],
  tabs: ["cmd", "fields", "lastAccessedBefore", "tabIds", "operation", "muted", "previewId"],
  downloads: ["cmd", "id", "searchRef", "includeHistory", "limit"],
  workspace: ["cmd", "id", "name", "revision", "tabIds", "previewId", "planId", "offset"],
  inbox: ["cmd", "id", "limit"],
  bookmarks: [
    "cmd",
    "id",
    "parentId",
    "foldersOnly",
    "limit",
    "cursor",
    "paths",
    "fullUrls",
    "query",
    "depth",
    "previewId",
    "peerProfile",
    "peerFolderId",
    "pairId",
    "revision",
    "decisions",
    "offset",
    "edits",
  ],
  search: ["query", "sources", "limit", "cursor", "host", "start", "end"],
  search_detail: ["source", "searchRef"],
  bookmark_suggestions: ["days", "minDays", "limit", "excludeHosts"],
  navigate: ["url", "newTab", ...tabTargetArgs, "group_title", ...presetArgs],
  window_new: ["url", ...presetArgs],
  borrow_tab: ["url", "tabId"],
  find_tab: ["url", "active"],
  switch_tab: ["tabId"],
  list_tabs: [],
  list_targets: [],
  close_tab: tabTargetArgs,
  close_session: [],
  release_tabs: ["keep", "close"],
  preset: ["cmd", ...presetArgs],
  snapshot: snapshotArgs,
  find: ["query", ...snapshotArgs],
  read_page: [...tabTargetArgs, "offset", "pageSize"],
  evaluate: [...tabTargetArgs, "code", "contextId"],
  get: [...tabTargetArgs, "selector", "property", "attribute"],
  is: [...tabTargetArgs, "selector", "property"],
  locate: [
    ...tabTargetArgs,
    "by",
    "value",
    "name",
    "nth",
    "cmd",
    "text",
    "property",
    "attribute",
    "button",
    "amount",
    "direction",
    "x",
    "y",
  ],
  click: clickArgs,
  dblclick: clickArgs,
  mouse_click: clickArgs,
  hover: selectorOnlyArgs,
  focus: selectorOnlyArgs,
  check: selectorOnlyArgs,
  uncheck: selectorOnlyArgs,
  fill: [...tabTargetArgs, "selector", "value"],
  select_option: [...tabTargetArgs, "selector", "value"],
  key_type: [...tabTargetArgs, "selector", "text"],
  send_keys: [...tabTargetArgs, "keys", "key"],
  keyboard: [...tabTargetArgs, "cmd", "key", "keys", "text"],
  mouse: [...tabTargetArgs, "cmd", "x", "y", "button", "amount"],
  scroll: [...tabTargetArgs, "selector", "direction", "amount", "x", "y"],
  drag: [...tabTargetArgs, "from", "to"],
  wait: [
    ...tabTargetArgs,
    "selector",
    "expression",
    "load",
    "text",
    "url",
    "idle",
    "state",
    "ms",
    "timeoutMs",
  ],
  dialog: [...tabTargetArgs, "accept", "promptText"],
  dialog_status: tabTargetArgs,
  frame: [...tabTargetArgs, "cmd", "selector", "frameId", "name", "url"],
  emulate: [
    ...tabTargetArgs,
    "width",
    "height",
    "deviceScaleFactor",
    "mobile",
    "colorScheme",
    "latitude",
    "longitude",
    "offline",
    "data",
  ],
  cookies: [...tabTargetArgs, "cmd", "name", "data"],
  storage: [...tabTargetArgs, "cmd", "kind", "name", "value"],
  console: [...tabTargetArgs, "cmd"],
  network: [...tabTargetArgs, "cmd", "filter", "requestId"],
  upload: [...tabTargetArgs, "selector", "files"],
  download: [...tabTargetArgs, "url", "filename"],
  screenshot: [...tabTargetArgs, "format", "quality", "selector", "fullPage", "path"],
  save_as_pdf: [...tabTargetArgs, "paper_format", "landscape", "scale", "print_background", "path"],
  cdp: [...tabTargetArgs, "method", "params", "sessionId"],
  cdp_attach: ["tabId"],
  cdp_detach: tabTargetArgs,
  artifact_read: ["handle"],
  artifact_close: ["handle"],
  history: [...tabTargetArgs, "cmd"],
  batch: ["steps"],
};

function unknownKeys(record: object, allowed: readonly string[]): string[] {
  const allowedSet = new Set(allowed);
  return Object.entries(record as Record<string, unknown>)
    .filter(([key, value]) => value !== undefined && !allowedSet.has(key))
    .map(([key]) => key)
    .toSorted();
}

export function unknownArgWarnings(action: string, args: Args | undefined, prefix = ""): string[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const allowed = actionArgKeys[action];
  if (!allowed) return [];
  const warnings: string[] = [];
  const unknown = unknownKeys(args, allowed);
  if (unknown.length) {
    warnings.push(
      `${prefix}unknown arg(s) for ${action}: ${unknown.join(", ")} (supported: ${allowed.length ? allowed.join(", ") : "none"})`,
    );
  }
  if (
    allowed.includes("zen") &&
    args.zen &&
    typeof args.zen === "object" &&
    !Array.isArray(args.zen)
  ) {
    const unknownZen = unknownKeys(args.zen, zenArgKeys);
    if (unknownZen.length) {
      warnings.push(
        `${prefix}unknown zen arg(s) for ${action}: ${unknownZen.join(", ")} (supported: ${zenArgKeys.join(", ")})`,
      );
    }
  }
  return warnings;
}

export function commandWarnings(action: string, args: Args | undefined): string[] {
  const warnings = unknownArgWarnings(action, args);
  if (action === "batch" && Array.isArray(args?.steps)) {
    const count = args.steps.length;
    for (const [index, step] of args.steps.entries()) {
      if (step && typeof step === "object" && typeof step.action === "string") {
        warnings.push(
          ...unknownArgWarnings(
            step.action,
            step.args,
            `batch step ${index + 1} of ${count} (${step.action}): `,
          ),
        );
      }
    }
  }
  return warnings;
}

export function withWarnings(result: object, warnings: string[]): object {
  return warnings.length ? { warnings, ...result } : result;
}

export function prependErrorWarnings(error: unknown, warnings: string[]): never {
  if (!warnings.length) throw error;
  const { code, message } = fault(error as Error);
  if (code !== "invalid_args") throw error;
  const prefix = `warning: ${warnings.join("; ")}`;
  fail(code, message.startsWith(prefix) ? message : `${prefix}; ${message}`);
}

export function batchStepFailure(
  step: { action: string; args?: Args },
  index: number,
  count: number,
  error: unknown,
): never {
  const { code, message } = fault(error as Error);
  const warnings = code === "invalid_args" ? unknownArgWarnings(step.action, step.args) : [];
  const detail = warnings.length ? `warning: ${warnings.join("; ")}; ${message}` : message;
  fail(code, `batch step ${index + 1} of ${count} (${step.action}): ${detail}`);
}

export async function executeChecked(
  command: Command,
  runner: (command: Command) => Promise<object>,
  onError?: (error: Error) => void,
): Promise<object> {
  const warnings = commandWarnings(command.action, command.args);
  try {
    return withWarnings(await runner(command), warnings);
  } catch (error) {
    onError?.(error as Error);
    if (!warnings.length) throw error;
    const topWarnings =
      command.action === "batch" && /^batch step \d+ of \d+ /u.test(fault(error as Error).message)
        ? unknownArgWarnings("batch", command.args)
        : warnings;
    prependErrorWarnings(error, topWarnings);
  }
}
export function stringArg(value: string | undefined, name: string): string {
  if (typeof value !== "string" || !value) fail("invalid_args", `${name} is required`);
  return value;
}
function isChoice<T extends string>(value: string | undefined, choices: readonly T[]): value is T {
  return choices.some((choice) => choice === value);
}
// value, or fallback when value is omitted. Any other value fails with
// invalid_args, so that a misspelled option is not taken for the default.
function choiceArg<const T extends string>(
  value: string | undefined,
  name: string,
  choices: readonly T[],
  fallback?: T,
): T {
  const chosen = value ?? fallback;
  if (!isChoice(chosen, choices))
    fail(
      "invalid_args",
      `${name} must be ${choices.slice(0, -1).join(", ")} or ${choices[choices.length - 1]}`,
    );
  return chosen;
}
function numberIn(value: number | undefined, min = -Infinity, max = Infinity): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}
function integerIn(value: number | undefined, min: number, max: number): value is number {
  return Number.isInteger(value) && numberIn(value, min, max);
}
export const subcommands = {
  migration: ["compare", "page", "cancel"],
  local_bookmarks: ["prepare", "inspect", "selection", "preview", "apply", "cancel"],
  watch: [
    "preview",
    "add",
    "list",
    "history",
    "events",
    "diff",
    "ack",
    "pause",
    "resume",
    "remove",
  ],
  tabs: ["inspect", "preview", "apply"],
  downloads: ["list", "source"],
  workspace: ["list", "preview", "save", "plan", "restore", "status", "delete_preview", "delete"],
  inbox: ["list", "status", "get", "ack"],
  bookmarks: [
    "roots",
    "children",
    "get",
    "tree",
    "recent",
    "search",
    "stats",
    "duplicates",
    "sync_preview",
    "sync_apply",
    "sync_status",
    "sync_cancel",
    "sync_forget",
    "preview",
    "apply",
    "status",
    "cancel",
  ],
  console: ["start", "list", "clear", "stop"],
  network: ["start", "stop", "list", "detail"],
  frame: ["list", "main"],
  history: ["list", "back", "forward", "reload"],
  storage: ["list", "get", "set", "remove", "clear"],
  keyboard: ["down", "up", "insertText"],
  cookies: ["list", "set", "delete", "clear"],
  mouse: ["move", "down", "up", "wheel"],
  preset: ["status"],
  locate: [
    "get",
    "is",
    "click",
    "dblclick",
    "fill",
    "check",
    "uncheck",
    "focus",
    "hover",
    "scroll",
    "key_type",
  ],
} as const;
export function consoleCommand(args: Args): "start" | "list" | "clear" | "stop" {
  return choiceArg(args.cmd, "console cmd", subcommands.console, "list");
}
type NetworkCommand = { cmd: "start" | "stop" | "list" } | { cmd: "detail"; requestId: string };
export function networkCommand(args: Args): NetworkCommand {
  const cmd = choiceArg(args.cmd, "network cmd", subcommands.network, "list");
  return cmd === "detail" ? { cmd, requestId: stringArg(args.requestId, "requestId") } : { cmd };
}
// frame returns to the main document, lists frames, or selects the frame that
// selector, frameId, name or url names.
export function frameCommand(args: Args): "main" | "list" | "select" {
  const cmd =
    args.cmd === undefined ? undefined : choiceArg(args.cmd, "frame cmd", subcommands.frame);
  if (args.selector === "main") return "main";
  if (cmd !== undefined) return cmd;
  if (
    [args.selector, args.frameId, args.name, args.url].every(
      (value) => value === undefined || value === "",
    )
  )
    fail("invalid_args", "frame needs cmd list or main, or one of selector, frameId, name, url");
  return "select";
}
const getProperties = [
  "text",
  "html",
  "value",
  "attr",
  "count",
  "box",
  "styles",
  "title",
  "url",
] as const;
type GetProperty = (typeof getProperties)[number];
// The property that get reads, and the attribute that attr reads.
export function getArgs(args: Args): { property: GetProperty; attribute: string } {
  const property = choiceArg(args.property, "get property", getProperties, "text");
  return { property, attribute: property === "attr" ? stringArg(args.attribute, "attribute") : "" };
}
type StorageCommand = {
  cmd: "list" | "get" | "set" | "remove" | "clear";
  kind: "local" | "session";
  name: string;
  value: string;
};
// get, set and remove name a key, and set writes a string value.
export function storageArgs(args: Args): StorageCommand {
  const cmd = choiceArg(args.cmd, "storage cmd", subcommands.storage, "list");
  const kind = choiceArg(args.kind, "storage kind", ["local", "session"], "local");
  const name =
    cmd === "get" || cmd === "set" || cmd === "remove" ? stringArg(args.name, "name") : "";
  let value = "";
  if (cmd === "set") {
    if (typeof args.value !== "string") fail("invalid_args", "storage set needs a string value");
    value = args.value;
  }
  return { cmd, kind, name, value };
}
type Cookie = {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expires?: number;
  sameSite?: "Strict" | "Lax" | "None";
};
export type CookiesCommand =
  | { cmd: "list" | "clear" }
  | { cmd: "delete"; name: string }
  | { cmd: "set"; cookie: Cookie };
function cookieField(data: JsonObject, key: string, type: "string"): string | undefined;
function cookieField(data: JsonObject, key: string, type: "number"): number | undefined;
function cookieField(data: JsonObject, key: string, type: "boolean"): boolean | undefined;
function cookieField(data: JsonObject, key: string, type: string): Json | undefined {
  const value = data[key];
  if (value !== undefined && typeof value !== type)
    fail("invalid_args", `cookie ${key} must be a ${type}`);
  return value;
}
// set reads the cookie from data. It needs a name; value defaults to an empty
// string, and the other fields that Chrome and Firefox share are type-checked.
export function cookiesArgs(args: Args): CookiesCommand {
  const cmd = choiceArg(args.cmd, "cookies cmd", subcommands.cookies, "list");
  if (cmd === "delete") return { cmd, name: stringArg(args.name, "name") };
  if (cmd !== "set") return { cmd };
  const data = args.data ?? {};
  if (typeof data !== "object" || data === null || Array.isArray(data))
    fail("invalid_args", "cookies set data must be an object of cookie fields");
  const sameSite = cookieField(data, "sameSite", "string");
  const cookie: Cookie = {
    name: stringArg(cookieField(data, "name", "string"), "cookie name"),
    value: cookieField(data, "value", "string") ?? "",
    domain: cookieField(data, "domain", "string"),
    path: cookieField(data, "path", "string"),
    secure: cookieField(data, "secure", "boolean"),
    httpOnly: cookieField(data, "httpOnly", "boolean"),
    expires: cookieField(data, "expires", "number"),
    sameSite:
      sameSite === undefined
        ? undefined
        : choiceArg(sameSite, "cookie sameSite", ["Strict", "Lax", "None"]),
  };
  return { cmd, cookie };
}
// The extra HTTP headers of emulate data. An empty object removes them.
export function headerEntries(data: JsonObject): [string, string][] {
  if (typeof data !== "object" || data === null || Array.isArray(data))
    fail("invalid_args", "emulate data must be an object of header names and values");
  const entries = Object.entries(data);
  const headers = entries.flatMap(([name, value]): [string, string][] =>
    typeof value === "string" && !/[\r\n]/u.test(name + value) ? [[name, value]] : [],
  );
  if (
    entries.length > 128 ||
    headers.length !== entries.length ||
    JSON.stringify(data).length > 32768
  )
    fail("invalid_args", "headers must be at most 128 string values / 32 KiB without CR or LF");
  return headers;
}
export const emulationKeys = [
  "width",
  "height",
  "deviceScaleFactor",
  "mobile",
  "colorScheme",
  "latitude",
  "longitude",
  "offline",
  "data",
] as const;
type Emulation = {
  metrics?: { width: number; height: number; deviceScaleFactor: number; mobile: boolean };
  colorScheme?: "dark" | "light";
  geolocation?: { latitude: number; longitude: number };
  offline?: boolean;
  headers?: [string, string][];
};
// The overrides that emulate asks for. A field that cannot take effect as
// given, such as mobile without width and height, fails instead of being
// skipped.
export function emulation(args: Args): Emulation {
  if (emulationKeys.every((key) => args[key] === undefined))
    fail("invalid_args", `emulate needs at least one of ${emulationKeys.join(", ")}`);
  const result: Emulation = {};
  const { width, height, deviceScaleFactor = 1, mobile = false } = args;
  if ([width, height, args.deviceScaleFactor, args.mobile].some((value) => value !== undefined)) {
    if (!integerIn(width, 1, 16384) || !integerIn(height, 1, 16384))
      fail("invalid_args", "device metrics need width and height, integers from 1 to 16384");
    // 0 keeps the screen's own ratio, as in Emulation.setDeviceMetricsOverride.
    if (!numberIn(deviceScaleFactor, 0))
      fail("invalid_args", "deviceScaleFactor must be 0 or a positive number");
    if (typeof mobile !== "boolean") fail("invalid_args", "mobile must be a boolean");
    result.metrics = { width, height, deviceScaleFactor, mobile };
  }
  if (args.colorScheme !== undefined)
    result.colorScheme = choiceArg(args.colorScheme, "colorScheme", ["dark", "light"]);
  const { latitude, longitude } = args;
  if (latitude !== undefined || longitude !== undefined) {
    if (!numberIn(latitude, -90, 90) || !numberIn(longitude, -180, 180))
      fail(
        "invalid_args",
        "geolocation needs latitude from -90 to 90 and longitude from -180 to 180",
      );
    result.geolocation = { latitude, longitude };
  }
  if (args.offline !== undefined) {
    if (typeof args.offline !== "boolean") fail("invalid_args", "offline must be a boolean");
    result.offline = args.offline;
  }
  if (args.data !== undefined) result.headers = headerEntries(args.data);
  return result;
}
export function buttonArg(button: Args["button"]): "left" | "right" | "middle" {
  return choiceArg(button, "button", ["left", "right", "middle"], "left");
}
type MouseCommand = {
  cmd: "move" | "down" | "up" | "wheel";
  x: number;
  y: number;
  button: "left" | "right" | "middle";
  amount: number;
};
// move, down and up act at x and y. wheel defaults to the top-left corner of
// the viewport and to 100 pixels.
export function mouseArgs(args: Args): MouseCommand {
  const cmd = choiceArg(args.cmd, "mouse cmd", subcommands.mouse);
  const origin = cmd === "wheel" ? 0 : undefined;
  const { x = origin, y = origin, amount = 100 } = args;
  if (!numberIn(x) || !numberIn(y)) fail("invalid_args", `mouse ${cmd} needs finite x and y`);
  if (!numberIn(amount, -100000, 100000))
    fail("invalid_args", "mouse amount must be from -100000 to 100000");
  return { cmd, x, y, button: buttonArg(args.button), amount };
}
type ScrollCommand = {
  direction: "up" | "down" | "left" | "right";
  amount: number;
  x: number;
  y: number;
};
// scroll without a selector turns the wheel at x and y, 600 pixels down by
// default.
export function scrollArgs(args: Args): ScrollCommand {
  const direction = choiceArg(
    args.direction,
    "scroll direction",
    ["up", "down", "left", "right"],
    "down",
  );
  const { amount = 600, x = 200, y = 200 } = args;
  if (!numberIn(amount, 0, 100000)) fail("invalid_args", "scroll amount must be from 0 to 100000");
  if (!numberIn(x) || !numberIn(y)) fail("invalid_args", "scroll needs finite x and y");
  return { direction, amount, x, y };
}
export function historyCommand(args: Args): "list" | "back" | "forward" | "reload" {
  return choiceArg(args.cmd, "history cmd", subcommands.history, "list");
}
// insertText types text; down and up press a key.
export function keyboardCommand(
  args: Args,
): { cmd: "insertText"; text: string } | { cmd: "down" | "up"; key: string } {
  const cmd = choiceArg(args.cmd, "keyboard cmd", subcommands.keyboard);
  if (cmd !== "insertText") return { cmd, key: stringArg(args.key ?? args.keys, "key") };
  if (typeof args.text !== "string")
    fail("invalid_args", "keyboard insertText needs a string text");
  return { cmd, text: args.text };
}
export type SnapshotOptions = { compact: boolean; maxLines: number; maxChars: number };
// A bare snapshot returns the compact tree and stops near 24000 characters,
// which typically leaves its JSON result within the roughly 30,000 characters
// that agent shells such as Claude Code show inline. find searches the full
// tree, since it returns at most 100 lines.
export const snapshotDefaults: SnapshotOptions = {
  compact: true,
  maxLines: 4000,
  maxChars: 24_000,
};
export const findDefaults: SnapshotOptions = { compact: false, maxLines: 4000, maxChars: 192_000 };
export function snapshotOptions(args: Args, defaults: SnapshotOptions): SnapshotOptions {
  const {
    compact = defaults.compact,
    maxLines = defaults.maxLines,
    maxChars = defaults.maxChars,
  } = args;
  if (!Number.isSafeInteger(maxLines) || maxLines < 1 || maxLines > 4000)
    fail("invalid_args", "maxLines must be an integer from 1 to 4000");
  if (!Number.isSafeInteger(maxChars) || maxChars < 256 || maxChars > 192_000)
    fail("invalid_args", "maxChars must be an integer from 256 to 192000");
  return { compact, maxLines, maxChars };
}
export function idleWindow(idle: Args["idle"]): number | undefined {
  if (idle === undefined) return undefined;
  if (idle === true) return 300;
  if (typeof idle !== "number" || !Number.isFinite(idle) || idle < 50 || idle > 5000)
    fail("invalid_args", "idle must be true or 50–5000 ms");
  return idle;
}
export const recordTypes = [
  "outline",
  "links",
  "images",
  "code_blocks",
  "tables",
  "selection",
  "article",
  "metadata",
  "feeds",
  "structured_data",
  "citation",
];
export function validateExtraction(args: Args) {
  if (args.cursor !== undefined) {
    if (typeof args.cursor !== "string" || !args.cursor || Object.keys(args).length !== 1)
      fail("invalid_args", "pass a cursor on its own");
    return;
  }
  if (
    !args.type ||
    !recordTypes.includes(args.type) ||
    Object.keys(args).some((k) => !actionArgKeys.extract!.includes(k))
  )
    fail("invalid_args", "select one supported record type");
  if (
    args.external !== undefined &&
    (!["links", "images"].includes(args.type) || typeof args.external !== "boolean")
  )
    fail("invalid_args", "external is a boolean for links and images");
  if (
    args.selector !== undefined &&
    (typeof args.selector !== "string" || !args.selector.trim() || args.selector.length > 2048)
  )
    fail("invalid_args", "select one root");
  if (args.limit !== undefined && !integerIn(args.limit, 1, 100))
    fail("invalid_args", "limit must be 1–100");
}
export const diagnosticChecks = ["layout", "styles", "accessibility", "fonts", "performance"];
export const diagnosticStyles = [
  "display",
  "visibility",
  "overflow",
  "overflow-x",
  "overflow-y",
  "opacity",
  "pointer-events",
  "position",
  "z-index",
  "font-size",
  "line-height",
  "white-space",
  "width",
  "height",
];
export function validateDiagnostic(args: Args) {
  if (Object.keys(args).some((key) => !actionArgKeys.diagnose!.includes(key)))
    fail("invalid_args", "unexpected diagnostic option");
  if (typeof args.selector !== "string" || !args.selector.trim() || args.selector.length > 2048)
    fail("invalid_args", "select one element");
  if (
    args.marker !== undefined &&
    (typeof args.marker !== "string" || !args.marker.trim() || args.marker.length > 2048)
  )
    fail("invalid_args", "select a page marker");
  for (const [chosen, allowed] of [
    [args.checks, diagnosticChecks],
    [args.properties, diagnosticStyles],
  ] as const) {
    if (
      chosen !== undefined &&
      (!Array.isArray(chosen) ||
        !chosen.length ||
        chosen.length > allowed.length ||
        chosen.some((k) => !allowed.includes(k)))
    )
      fail("invalid_args", "select supported checks and computed properties");
  }
  if (args.properties && args.checks && !args.checks.includes("styles"))
    fail("invalid_args", "properties require styles");
}
export const separateBatchActions = [
  "migration",
  "local_bookmarks",
  "watch",
  "tabs",
  "downloads",
  "workspace",
  "inbox",
  "bookmarks",
  "search",
  "search_detail",
  "bookmark_suggestions",
  "capabilities",
  "batch",
  "close_session",
  "screenshot",
  "save_as_pdf",
  "artifact_read",
  "artifact_close",
];

// refuse lets a browser report a step it cannot perform the way a single call
// would, before any other check of that step.
export function batchSteps(
  steps: Args["steps"],
  refuse?: (action: string, args: Args) => void,
): NonNullable<Args["steps"]> {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 64)
    fail("invalid_args", "batch needs an array of 1–64 steps");
  for (const [index, step] of steps.entries()) {
    const field = `batch step ${index + 1} of ${steps.length}`;
    if (!step || typeof step !== "object" || Array.isArray(step))
      fail("invalid_args", `${field} must be an object with an action field`);
    if (typeof step.action !== "string" || !step.action.trim())
      fail("invalid_args", `${field}: action must be a non-empty string`);
    if (
      step.args !== undefined &&
      (step.args === null || typeof step.args !== "object" || Array.isArray(step.args))
    )
      fail("invalid_args", `${field}: args must be an object`);
    const args = step.args ?? {};
    try {
      refuse?.(step.action, args);
    } catch (error) {
      batchStepFailure(step, index, steps.length, error);
    }
    if (separateBatchActions.includes(step.action))
      fail("invalid_args", `${field}: run ${step.action} as a separate call`);
    try {
      switch (step.action) {
        case "diagnose":
          validateDiagnostic(args);
          break;
        case "extract":
          validateExtraction(args);
          break;
        case "wait":
          validateWaitArgs(args);
          break;
        case "click":
        case "dblclick":
        case "mouse_click":
          if (
            !(typeof args.selector === "string" && args.selector) &&
            !(Number.isFinite(args.x) && Number.isFinite(args.y))
          )
            fail("invalid_args", "selector or finite x/y coordinates required");
          buttonArg(args.button);
          break;
        case "fill":
          stringArg(args.selector, "selector");
          if (typeof args.value !== "string") fail("invalid_args", "value must be a string");
          break;
        case "check":
        case "uncheck":
        case "focus":
        case "hover":
          stringArg(args.selector, "selector");
          break;
        case "select_option":
          stringArg(args.selector, "selector");
          stringArg(args.value, "value");
          break;
        case "drag":
          stringArg(args.from, "from");
          stringArg(args.to, "to");
          break;
        case "snapshot":
          snapshotOptions(args, snapshotDefaults);
          break;
        case "find":
          stringArg(args.query, "query");
          snapshotOptions(args, findDefaults);
          break;
        case "send_keys":
          stringArg(args.keys ?? args.key, "keys");
          break;
        case "evaluate":
          stringArg(args.code, "code");
          break;
        case "get":
          getArgs(args);
          break;
        case "frame":
          frameCommand(args);
          break;
        case "mouse":
          mouseArgs(args);
          break;
        case "scroll":
          if (!args.selector) scrollArgs(args);
          break;
        case "history":
          historyCommand(args);
          break;
        case "keyboard":
          keyboardCommand(args);
          break;
        case "emulate":
          emulation(args);
          break;
        case "storage":
          storageArgs(args);
          break;
        case "cookies":
          cookiesArgs(args);
          break;
        case "console":
          consoleCommand(args);
          break;
        case "network":
          networkCommand(args);
          break;
      }
    } catch (error) {
      batchStepFailure(step, index, steps.length, error);
    }
  }
  return steps;
}
// The deadline or a cancellation ended the command, and the browser may already
// have acted. reason is the abort reason that bridge.ts gives the request's
// signal, such as "the session was closed".
export function expired(reason?: unknown): never {
  const cause = typeof reason === "string" ? reason : "request deadline reached";
  fail("outcome_unknown", `${cause}; observe before retrying`);
}
// Resolves after ms, or fails with outcome_unknown when the request ends first.
export async function pause(ms: number, signal: AbortSignal): Promise<void> {
  const stop = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => stop.resolve(false), ms);
  const abort = (): void => stop.resolve(true);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  const aborted = await stop.promise;
  clearTimeout(timer);
  signal.removeEventListener("abort", abort);
  if (aborted) expired(signal.reason);
}
// wait stops polling this long before the request deadline, so that its own
// answer reaches the daemon before the daemon answers the deadline.
const waitReserve = 500;
function waitTimedOut(): never {
  fail("wait_timeout", "the wait condition did not hold before the deadline");
}
// Runs one check of a wait condition. wait does not change the page, so a
// condition that has not held when the reserve begins is a known result, even
// when a slow check is still running; that check is abandoned. Under a
// deadline of a second or less the reserve is half of the remaining time, so
// wait checks at least once.
export async function waitCheck<T>(budget: Budget, check: () => Promise<T>): Promise<T> {
  budget.check();
  const remaining = budget.deadline - Date.now();
  const left = remaining - Math.min(waitReserve, remaining / 2);
  if (left <= 0) waitTimedOut();
  const reserve = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    try {
      waitTimedOut();
    } catch (error) {
      reserve.reject(error);
    }
  }, left);
  try {
    return await Promise.race([check(), reserve.promise]);
  } finally {
    clearTimeout(timer);
  }
}
export function validateWaitArgs(args: Args): {
  quietMs: number | undefined;
  delayMs: number | undefined;
  hasOther: boolean;
} {
  if (
    args.timeoutMs !== undefined &&
    (typeof args.timeoutMs !== "number" ||
      !Number.isFinite(args.timeoutMs) ||
      args.timeoutMs < 1 ||
      args.timeoutMs > 120000)
  ) {
    fail("invalid_args", "wait timeoutMs must be 1–120000");
  }
  if (args.load !== undefined) choiceArg(args.load, "wait load", ["load", "domcontentloaded"]);
  if (args.state !== undefined) choiceArg(args.state, "wait state", ["visible", "hidden"]);
  const quietMs = idleWindow(args.idle);
  if (quietMs !== undefined && args.state === "hidden") {
    fail("invalid_args", "wait idle does not support state: hidden");
  }
  const delayMs = args.ms;
  if (
    delayMs !== undefined &&
    (typeof delayMs !== "number" || !Number.isFinite(delayMs) || delayMs < 1 || delayMs > 30000)
  ) {
    fail("invalid_args", "wait ms must be 1–30000");
  }
  const hasOther = [args.selector, args.expression, args.load, args.text, args.url].some(
    (value) => typeof value === "string" && value.length > 0,
  );
  if (delayMs !== undefined && (hasOther || quietMs !== undefined || args.state !== undefined)) {
    fail("invalid_args", "wait ms cannot be combined with other wait conditions");
  }
  if (!hasOther && quietMs === undefined && delayMs === undefined) {
    fail("invalid_args", "wait requires selector, expression, load, text, url, idle or ms");
  }
  return { quietMs, delayMs, hasOther };
}
export function waitBudget(budget: Budget, timeoutMs: number | undefined): Budget {
  if (timeoutMs === undefined) return budget;
  return {
    signal: budget.signal,
    check: budget.check,
    deadline: Math.min(budget.deadline, Date.now() + timeoutMs),
  };
}
export async function waitPause(budget: Budget, ms: number): Promise<void> {
  budget.check();
  const left = budget.deadline - waitReserve - Date.now();
  if (left < ms) {
    if (left > 0) await pause(left, budget.signal);
    waitTimedOut();
  }
  await pause(ms, budget.signal);
}
// Sleeps until wait checks its condition again.
export async function nextPoll(budget: Budget): Promise<void> {
  const left = budget.deadline - waitReserve - Date.now();
  if (left <= 0) waitTimedOut();
  await pause(Math.min(75, left), budget.signal);
}
