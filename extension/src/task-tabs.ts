import { access } from "./access.js";
import { destination } from "./records.js";
import { accessEpoch } from "./search.js";
import { getSession, type Session } from "./state.js";
import { fail, type Args, type Budget } from "./protocol.js";

type Entry = { tabId: number; title: string; origin: string; reason?: string };
export type TabReview = {
  id: string;
  session: string;
  expires: number;
  muted: boolean;
  entries: Entry[];
};
type Preview = {
  used?: boolean;
  review: TabReview;
  generation: string;
  epoch: number;
  urls: Map<number, string>;
};
let pending: Preview | undefined;
let locked = false;
let watching = false;
function readTabReview() {
  return chrome.storage.session.get<{ approvedTabs?: string; tabReview?: TabReview }>([
    "approvedTabs",
    "tabReview",
  ]);
}
export async function resetTabReview() {
  const plan = pending;
  pending = undefined;
  if (!plan) {
    const { tabReview, approvedTabs } = await readTabReview();
    if (pending || (!tabReview && !approvedTabs)) return;
  }
  await chrome.storage.session.remove(["tabReview", "approvedTabs"]);
}
async function requireGrant() {
  if ((await access("taskTabs")) !== "available")
    fail("needs_permission", "enable task tab controls in Settings");
}
function observe() {
  if (watching) return;
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (
      change.url !== undefined ||
      change.status === "loading" ||
      change.discarded ||
      change.pinned ||
      change.mutedInfo ||
      change.audible
    )
      pending?.urls.delete(id);
  });
  chrome.tabs.onRemoved.addListener((id) => pending?.urls.delete(id));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes.sessions && pending) {
      const sessions = changes.sessions.newValue as Record<string, Session> | undefined;
      if (sessions?.[pending.review.session]?.generation !== pending.generation)
        void resetTabReview();
    }
    if (
      area === "session" &&
      changes.tabReview &&
      !changes.tabReview.newValue &&
      pending?.review.id === (changes.tabReview.oldValue as TabReview | undefined)?.id
    )
      pending = undefined;
    if (area === "local" && (changes["access.taskTabs"] || changes.channel || changes.token))
      void resetTabReview();
  });
  watching = true;
}
function risk(session: Session, tab: chrome.tabs.Tab, muted: boolean) {
  if (!tab.id || !session.tabs.includes(tab.id)) return "not_owned";
  if (tab.incognito || !destination(tab.url)) return "restricted";
  if (tab.active) return "active";
  if (tab.pinned) return "pinned";
  if (tab.discarded !== false || tab.status !== "complete" || tab.pendingUrl) return "unavailable";
  if (tab.audible !== false) return "audio";
  if (!tab.mutedInfo) return "unknown";
  if (tab.mutedInfo.muted === muted) return "unchanged";
  return undefined;
}
const fields = ["audible", "discarded", "lastAccessed", "pinned", "muted", "active"];
export function inspectTaskTabs(args: Args, tabs: chrome.tabs.Tab[], session: Session) {
  const keys = args.fields ?? fields;
  if (!Array.isArray(keys) || keys.length > fields.length || keys.some((k) => !fields.includes(k)))
    fail("invalid_args", "select tab status fields");
  const observedAt = Date.now();
  const before = args.lastAccessedBefore;
  if (before !== undefined && (!Number.isFinite(before) || before <= 0))
    fail("invalid_args", "provide lastAccessedBefore in milliseconds since the Unix epoch");
  let unknownLastAccessed = 0;
  const groups = new Map<string, number[]>();
  const items = [];
  for (const t of tabs) {
    const page = destination(t.url);
    if (!t.id || t.incognito || !page) continue;
    if (before !== undefined) {
      if (t.active !== false) continue;
      if (t.lastAccessed === undefined || !Number.isFinite(t.lastAccessed) || t.lastAccessed <= 0) {
        unknownLastAccessed++;
        continue;
      }
      if (t.lastAccessed >= before) continue;
    }
    const group = groups.get(page.href) ?? [];
    group.push(t.id);
    groups.set(page.href, group);
    const values: Record<string, boolean | number | undefined> = {
      audible: t.audible,
      discarded: t.discarded,
      lastAccessed: t.lastAccessed,
      pinned: t.pinned,
      muted: t.mutedInfo?.muted,
      active: t.active,
    };
    items.push({
      tabId: t.id,
      title: /[?#]/u.test(t.title ?? "") ? page.origin : t.title?.slice(0, 256),
      origin: page.origin,
      borrowed: session.borrowed.includes(t.id),
      ...Object.fromEntries(keys.map((k) => [k, values[k] ?? "unknown"])),
    });
  }
  return {
    observedAt,
    items,
    duplicates: [...groups.values()].filter((ids) => ids.length > 1),
    ...(before === undefined ? {} : { unknownLastAccessed }),
  };
}

async function apply(args: Args, session: Session, generation: string, budget: Budget) {
  const plan = pending;
  const { approvedTabs, tabReview } = await readTabReview();
  if (
    !plan ||
    plan.used ||
    plan.review.id !== tabReview?.id ||
    plan.generation !== generation ||
    plan.review.id !== args.previewId ||
    plan.epoch !== accessEpoch() ||
    plan.review.expires <= Date.now()
  )
    fail("stale_preview", "review the selected tabs again");
  if (approvedTabs !== plan.review.id) fail("approval_required", "approve this change in Settings");
  plan.used = true;
  const { entries, muted } = plan.review;
  const results = [];
  for (const { tabId, reason } of entries) {
    if (reason) {
      results.push({ tabId, state: "skipped", reason });
      continue;
    }
    const grant = await access("taskTabs");
    const live = await chrome.tabs.get(tabId).catch((cause: Error) => {
      if (!session.tabs.includes(tabId)) return undefined;
      fail("tab_missing", "read task tab " + tabId + ": " + cause.message);
    });
    const blocked = live && risk(session, live, muted);
    if (
      plan !== pending ||
      !live ||
      blocked ||
      live.url !== plan.urls.get(tabId) ||
      plan.epoch !== accessEpoch() ||
      plan.review.expires <= Date.now() ||
      grant !== "available"
    ) {
      results.push({ tabId, state: "skipped", reason: blocked ?? "changed" });
      continue;
    }
    budget.check();
    try {
      await chrome.tabs.update(tabId, { muted });
      const tab = await chrome.tabs.get(tabId);
      if (tab.url !== live.url || tab.mutedInfo?.muted !== muted) {
        results.push({ tabId, state: "uncertain" });
        break;
      }
      results.push({ tabId, state: "confirmed" });
    } catch {
      results.push({ tabId, state: "uncertain" });
      break;
    }
  }
  return { results, remaining: entries.slice(results.length).map((e) => e.tabId) };
}
export async function taskTabs(args: Args, generation: string, budget: Budget, name: string) {
  const epoch = accessEpoch();
  await requireGrant();
  if (args.cmd !== "inspect" && args.lastAccessedBefore !== undefined)
    fail("invalid_args", "lastAccessedBefore is only available for inspect");
  observe();
  if (locked) fail("busy", "a tab review is in progress");
  locked = true;
  try {
    const session = await getSession(name);
    if (args.cmd === "apply") {
      try {
        return await apply(args, session, generation, budget);
      } finally {
        if (pending?.used) await resetTabReview();
      }
    }
    const tabs = await Promise.all(
      [...session.tabs, ...session.borrowed].map((id) => chrome.tabs.get(id)),
    );
    budget.check();
    if (epoch !== accessEpoch()) fail("needs_permission", "tab access changed");
    if (args.cmd === "inspect") return inspectTaskTabs(args, tabs, session);
    if (
      args.cmd !== "preview" ||
      args.operation !== "mute" ||
      typeof args.muted !== "boolean" ||
      !Array.isArray(args.tabIds) ||
      !args.tabIds.length ||
      args.tabIds.length > 32 ||
      new Set(args.tabIds).size !== args.tabIds.length
    )
      fail("invalid_args", "select task tabs and an explicit mute state");
    if (
      pending &&
      pending.generation !== generation &&
      pending.review.expires > Date.now() &&
      pending.epoch === epoch
    )
      fail("busy", "finish the pending tab review");
    const muted = args.muted;
    const urls = new Map<number, string>();
    const entries = args.tabIds.map((tabId) => {
      const tab = tabs.find((t) => t.id === tabId);
      if (!tab) fail("invalid_args", "select tabs belonging to this task");
      const reason = risk(session, tab, muted);
      const origin = destination(tab.url)?.origin ?? "";
      if (!reason) urls.set(tabId, tab.url!);
      return { tabId, origin, title: origin ? (tab.title?.slice(0, 256) ?? "") : "", reason };
    });
    const review = {
      id: crypto.randomUUID(),
      expires: Date.now() + 120000,
      session: name,
      entries,
      muted,
    };
    pending = { review, generation, epoch, urls };
    if (urls.size) await chrome.storage.session.set({ tabReview: review });
    else await resetTabReview();
    return {
      previewId: urls.size ? review.id : undefined,
      decisions: entries.map(({ tabId, reason }) => ({ tabId, reason, eligible: !reason })),
    };
  } finally {
    locked = false;
  }
}
