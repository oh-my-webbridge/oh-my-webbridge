import { access } from "./access.js";
import { accessEpoch } from "./search.js";
import { destination, integer } from "./records.js";
import { actionArgKeys, fail, fault, type Args, type Command, type Budget } from "./protocol.js";
import type { Sample } from "./watch-page.js";

type Execute = (cmd: Command, budget: Budget) => Promise<object>;
type Target = {
  url: string;
  selector: string;
  ready: string;
  intervalMinutes: number;
  retention: number;
  expires: number;
};
export type WatchReview = Target & {
  id: string;
  session: string;
  generation: string;
  epoch: number;
  validUntil: number;
  text: string;
};
type Version = { revision: number; time: number; text: string };
type Entry = Target & {
  id: string;
  state: "pending" | "active" | "paused" | "delayed";
  lastSuccess?: number;
  reviewRequired?: boolean;
  reason?: string;
  next: number;
  failures: number;
  revision: number;
  versions: Version[];
  events: number[];
  gap: boolean;
  attempts: { at: number; status: string }[];
  run?: string;
};
type Store = { items: Entry[]; cleanup?: string };
const role = /^omw-watch-[a-f0-9-]{36}$/u;
let active = false;
let writing = Promise.resolve();

async function transaction<T>(edit: (store: Store) => Promise<T>): Promise<T> {
  const previous = writing;
  let finish!: () => void;
  writing = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await previous;
  try {
    const { pageSchedules: stored } = await chrome.storage.local.get<{ pageSchedules?: Store }>(
      "pageSchedules",
    );
    const store: Store = stored ?? { items: [] };
    const before = JSON.stringify(store);
    store.items = store.items.filter((w) => w.expires > Date.now());
    const result = await edit(store);
    if (JSON.stringify(store) !== before) await chrome.storage.local.set({ pageSchedules: store });
    return result;
  } finally {
    finish();
  }
}

function summary(w: Entry) {
  return {
    id: w.id,
    state: w.state,
    origin: new URL(w.url).origin,
    intervalMinutes: w.intervalMinutes,
    expires: w.expires,
    revision: w.revision,
    next: w.state === "paused" ? null : w.next,
    lastSuccess: w.lastSuccess,
    lastAttempt: w.attempts.at(-1),
    reason: w.reason,
  };
}
async function grant() {
  if ((await access("pageWatch")) !== "available")
    fail("needs_permission", "enable scheduled page checks in Settings");
}
async function sample(
  session: string,
  w: Pick<Target, "selector" | "ready" | "url">,
  budget: Budget,
  execute: Execute,
) {
  const value = (await execute(
    { session, action: "watch", args: { selector: w.selector, ready: w.ready } },
    { ...budget, stage: "sample" },
  )) as Sample;
  budget.check();
  if (value.url !== w.url || value.error || !value.text)
    fail(value.error ?? "needs_review", "verify the page, ready marker and text selector");
  return value.text;
}

async function preview(
  session: string,
  args: Args,
  generation: string,
  budget: Budget,
  execute: Execute,
) {
  const url = destination(args.url)?.href;
  if (
    !url ||
    typeof args.selector !== "string" ||
    !args.selector.trim() ||
    args.selector.length > 1024 ||
    typeof args.ready !== "string" ||
    !args.ready.trim() ||
    args.ready.length > 1024
  )
    fail("invalid_args", "choose an HTTP(S) address, a selector and a ready marker");
  const intervalMinutes = integer(args.intervalMinutes, 60, 10080);
  if (intervalMinutes < 15) fail("invalid_args", "choose an interval of at least 15 minutes");
  const epoch = accessEpoch();
  const target = {
    url,
    selector: args.selector,
    ready: args.ready,
    intervalMinutes,
    retention: integer(args.retention, 5, 10),
    expires: Date.now() + 7 * 86400000,
  };
  const text = await sample(session, target, budget, execute);
  await grant();
  if (epoch !== accessEpoch()) fail("stale_preview", "review the page again");
  const review: WatchReview = {
    ...target,
    id: crypto.randomUUID(),
    generation,
    session,
    epoch,
    text,
    validUntil: Date.now() + 120000,
  };
  await chrome.storage.session.set({ watchReview: review });
  return {
    previewId: review.id,
    expires: review.validUntil,
    bytes: new TextEncoder().encode(text).length,
  };
}
function diff(w: Entry, args: Args) {
  const left = w.versions.find((v) => v.revision === args.fromRevision);
  const right = w.versions.find((v) => v.revision === args.toRevision);
  if (!left || !right) fail("sample_unavailable", "select two retained revisions");
  const a = left.text.split("\n"),
    b = right.text.split("\n");
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (a.length > start && b.length > start && a.at(-1) === b.at(-1)) {
    a.pop();
    b.pop();
  }
  const changes = {
    line: start + 1,
    removed: a.slice(start, start + 100),
    added: b.slice(start, start + 100),
    truncated: Math.max(a.length, b.length) > start + 100,
  };
  return changes;
}

async function request(cmd: Command, budget: Budget, execute: Execute) {
  const args = cmd.args ?? {};
  const generation = budget.generation;
  if (!generation) fail("unsupported", "scheduled visits require a paired profile");
  if (
    typeof args !== "object" ||
    Array.isArray(args) ||
    Object.keys(args).some((k) => !actionArgKeys.watch!.includes(k))
  )
    fail("invalid_args", "unexpected watch field");
  await grant();
  if (args.cmd === "preview") return preview(cmd.session, args, generation, budget, execute);
  return transaction(async (store) => {
    await grant();
    budget.check();
    if (args.cmd === "add") {
      const { watchReview: r, watchApproved } = await chrome.storage.session.get<{
        watchReview?: WatchReview;
        watchApproved?: string;
      }>(["watchReview", "watchApproved"]);
      if (
        !r ||
        r.id !== args.previewId ||
        r.generation !== generation ||
        r.validUntil <= Date.now() ||
        r.epoch !== accessEpoch()
      )
        fail("stale_preview", "review the schedule again");
      if (watchApproved !== r.id) fail("approval_required", "approve future visits in Settings");
      if (store.items.length >= 10) fail("busy", "remove a watch first");
      if (store.items.some((w) => w.url === r.url && w.selector === r.selector))
        fail("duplicate", "this element is already watched");
      await chrome.storage.session.remove(["watchReview", "watchApproved"]);
      const row: Entry = {
        id: r.id,
        url: r.url,
        selector: r.selector,
        ready: r.ready,
        intervalMinutes: r.intervalMinutes,
        retention: r.retention,
        expires: r.expires,
        next: Date.now(),
        state: "pending",
        revision: 0,
        versions: [],
        events: [],
        gap: false,
        failures: 0,
        attempts: [],
      };
      store.items.push(row);
      return summary(row);
    }
    if (args.cmd === "list")
      return { items: store.items.map(summary), cleanupPending: !!store.cleanup };
    const w = store.items.find((item) => item.id === args.id);
    if (!w) fail("watch_missing", "select a current watch");
    switch (args.cmd) {
      case "remove":
        store.items = store.items.filter((row) => row !== w);
        return { removed: w.id };
      case "pause":
        if (w.state === "paused") return summary(w);
        w.state = "paused";
        w.reason = "manual";
        delete w.run;
        return summary(w);
      case "resume":
        if (store.cleanup || w.state !== "paused" || w.reviewRequired)
          fail("needs_review", "wait for cleanup, or remove the watch and review a new schedule");
        w.state = w.revision ? "active" : "pending";
        w.failures = 0;
        delete w.reason;
        return summary(w);
      case "history":
        return {
          attempts: w.attempts,
          versions: w.versions.map(({ time, revision }) => ({ time, revision })),
        };
      case "diff":
        return diff(w, args);
      case "ack":
        if (
          !Number.isInteger(args.revision) ||
          typeof args.revision !== "number" ||
          args.revision < 1 ||
          args.revision > w.revision
        )
          fail("invalid_args", "acknowledge an existing revision");
        w.events = w.events.filter((rev) => rev > Number(args.revision));
        if (!w.events.length) w.gap = false;
        return { pending: w.events.length };
      case "events":
        return {
          gap: w.gap,
          items: w.events.map((revision) => ({
            revision,
            available: w.versions.some((v) => v.revision === revision),
          })),
        };
      default:
        fail("invalid_args", "unknown watch command");
    }
  });
}

function publish(w: Entry, text: string | undefined, status: string) {
  const time = Date.now();
  w.attempts = [...w.attempts, { at: time, status }].slice(-20);
  delete w.run;
  if (text === undefined) {
    w.reason = status;
    w.reviewRequired = [
      "too_large",
      "needs_review",
      "needs_permission",
      "invalid_selector",
    ].includes(status);
    w.failures++;
    w.state =
      w.failures >= 3 || !["busy", "timeout", "browser_offline"].includes(status)
        ? "paused"
        : "delayed";
    return;
  }
  w.failures = 0;
  w.state = "active";
  w.lastSuccess = time;
  delete w.reason;
  if (w.versions.at(-1)?.text === text) return;
  const revision = ++w.revision;
  w.versions = [...w.versions, { revision, time, text }].slice(-w.retention);
  if (revision === 1) return;
  if (w.events.length >= 20) {
    w.events.shift();
    w.gap = true;
  }
  w.events.push(revision);
}

async function cleanup(session: string, execute: Execute) {
  const deadline = Date.now() + 8000;
  const signal = AbortSignal.timeout(8000);
  await execute(
    { session, action: "close_session" },
    {
      deadline,
      signal,
      check: () => {
        if (signal.aborted || Date.now() >= deadline) fail("timeout", "watch cleanup expired");
      },
    },
  );
}
async function tick(budget: Budget, execute: Execute) {
  if (active) return { busy: true };
  active = true;
  try {
    const task = "omw-watch-" + crypto.randomUUID();
    const job = await transaction(async (store) => {
      if (store.cleanup) return { session: store.cleanup };
      const target = store.items
        .filter((w) => w.state !== "paused" && w.next <= Date.now())
        .sort((a, b) => a.next - b.next)[0];
      if (!target) return;
      if ((await access("pageWatch")) !== "available") {
        publish(target, undefined, "needs_permission");
        return;
      }
      target.run = task;
      store.cleanup = task;
      target.next = Date.now() + target.intervalMinutes * 60000;
      return { session: task, target };
    });
    if (!job) return {};
    const { session, target } = job;
    if (!role.test(session)) fail("invalid_session", "invalid watch recovery task");
    let text: string | undefined;
    let status = "interrupted";
    try {
      if (target) {
        budget.check();
        await transaction(async (store) => {
          await grant();
          if (!store.items.some((w) => w.run === session && w.expires > Date.now()))
            fail("cancelled", "watch stopped");
        });
        budget.check();
        await execute(
          { session, action: "navigate", args: { url: target.url, newTab: true, preset: "none" } },
          budget,
        );
        text = await sample(session, target, budget, execute);
        status = "ok";
      }
    } catch (e) {
      status = fault(e as Error).code;
    }
    await cleanup(session, execute);
    await transaction(async (store) => {
      if (store.cleanup !== session) return;
      delete store.cleanup;
      const current = store.items.find((w) => w.run === session);
      if (!current) return;
      if ((await access("pageWatch")) !== "available")
        publish(current, undefined, "needs_permission");
      else if (budget.signal.aborted || Date.now() >= budget.deadline)
        publish(current, undefined, "timeout");
      else if (current.expires > Date.now()) publish(current, text, status);
    });
    return {};
  } finally {
    active = false;
  }
}

export function routeWatch(cmd: Command, budget: Budget, execute: Execute) {
  if (role.test(cmd.session)) fail("busy", "this task belongs to a scheduled visit");
  if (cmd.action !== "watch") return;
  return budget.stage === "tick" ? tick(budget, execute) : request(cmd, budget, execute);
}
export function watchAccess() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const unpaired =
      (changes.token && changes.token.oldValue !== changes.token.newValue) ||
      (changes.channel && !changes.channel.newValue);
    if (unpaired || changes["access.pageWatch"]?.newValue === false) {
      void chrome.storage.session.remove(["watchReview", "watchApproved"]);
      void transaction(async (store) => {
        if (unpaired) store.items = [];
        else
          for (const w of store.items) {
            w.state = "paused";
            w.reason = "needs_permission";
            w.reviewRequired = true;
            delete w.run;
          }
      });
    }
  });
}
