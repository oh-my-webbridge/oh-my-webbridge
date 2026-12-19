import { destination, integer } from "./records.js";
import { fail, fault, type Args, type Budget } from "./protocol.js";
import { sessionGenerations, sessionNames, pageClient } from "./state.js";
import { readConnection, readPreferences } from "./status.js";
import { format, resolveLanguage } from "./i18n.js";
import { updateWorkspaceReview, type WorkspaceReviewIntent } from "./workspace.js";

type Content = {
  kind: "page" | "selection" | "image" | "link";
  source: string;
  text?: string;
  title?: string;
  url?: string;
};
type Selection = { tabId: number; content: Content };
export type Handoff = {
  id: string;
  entries: Selection[];
  choices: Record<string, string>;
  expires: number;
};
export type Item = {
  id: string;
  generation: string;
  session: string;
  review: string;
  kind: Content["kind"];
  origin: string;
  size: number;
  created: number;
  expires: number;
  status: "pending" | "read" | "acknowledged";
  content?: Content;
};
export type Intent =
  | { inbox: "choose"; tabs: number[] }
  | { inbox: "send"; review: string; session: string; indices: number[]; full: boolean }
  | { inbox: "dismiss"; review: string }
  | { inbox: "revoke"; id: string };

const size = (value: object) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

const lifetime = 30 * 60000;
let queued = 0;
let tail = Promise.resolve();
let revision = 0;
let pairing = 0;
async function serial<T>(run: () => Promise<T>) {
  if (queued >= 16) fail("busy", "inbox is busy");
  queued++;
  const result = tail.then(run);
  tail = result.then(
    () => {
      queued--;
    },
    () => {
      queued--;
    },
  );
  return result;
}

async function destinations() {
  const names = (await sessionNames()).filter((name) => !pageClient(name));
  return sessionGenerations(names);
}
async function requireConnected() {
  const connection = await readConnection();
  if (connection.state !== "connected" || !connection.channel?.encrypted)
    fail("item_unavailable", "connect a paired profile first");
}
async function load() {
  const data = (await chrome.storage.session.get(["inboxItems", "handoff"])) as {
    inboxItems?: Item[];
    handoff?: Handoff;
  };
  const live = await destinations();
  const items = (data.inboxItems ?? []).filter(
    (r) => r.expires > Date.now() && live[r.session] === r.generation,
  );
  if (data.inboxItems && items.length !== data.inboxItems.length)
    await chrome.storage.session.set({ inboxItems: items });
  let handoff = data.handoff;
  if (handoff && handoff.expires <= Date.now()) {
    await chrome.storage.session.remove("handoff");
    handoff = undefined;
  }
  return { items, handoff, live };
}

export function quote(row: Content, full: boolean): Content {
  const printable = (raw: string) => {
    const link = new URL(raw);
    return full ? link.href : link.origin + link.pathname;
  };
  return {
    ...row,
    ...(!full && row.title && /[?#]/u.test(row.title)
      ? { title: printable(row.url ?? row.source) }
      : {}),
    source: printable(row.source),
    ...(row.url ? { url: printable(row.url) } : {}),
  };
}
function page(tab: chrome.tabs.Tab) {
  const url = destination(tab.url);
  if (!tab.id || tab.incognito || !url || tab.pendingUrl)
    fail("item_unavailable", "select a regular HTTP or HTTPS tab");
  return { tabId: tab.id, content: { kind: "page" as const, source: url.href, title: tab.title } };
}
async function stage(entries: Selection[], stamp: number) {
  await requireConnected();
  const choices = await destinations();
  if (!Object.keys(choices).length) fail("no_session", "start a task before sending a page");
  if (!entries.length || entries.length > 10 || entries.some((e) => size(e.content) > 16384))
    fail("result_too_large", "select up to ten items of at most 16 KiB each");
  const handoff: Handoff = {
    id: crypto.randomUUID(),
    entries,
    choices,
    expires: Date.now() + 120000,
  };
  if (stamp !== revision) fail("item_unavailable", "the source changed");
  await chrome.storage.session.set({ handoff, inboxIssue: null });
  if (stamp !== revision) {
    await chrome.storage.session.remove("handoff");
    fail("item_unavailable", "the source changed");
  }
  return { id: handoff.id };
}
export function menuSelection(info: chrome.contextMenus.OnClickData, tab: chrome.tabs.Tab) {
  // Chromium can report the main document twice. A child can have the same URL.
  if (
    info.editable ||
    info.pageUrl !== tab.url ||
    (info.frameId !== undefined && info.frameId !== 0) ||
    (info.frameUrl !== undefined && (info.frameId !== 0 || info.frameUrl !== info.pageUrl))
  )
    fail("item_unavailable", "select the main document");
  const entry: Selection = page(tab);
  const { source } = entry.content;
  if (info.selectionText) entry.content = { kind: "selection", source, text: info.selectionText };
  else if (info.srcUrl || info.linkUrl) {
    const url = destination(info.srcUrl ?? info.linkUrl);
    if (!url) fail("item_unavailable", "select an HTTP or HTTPS link");
    entry.content = { kind: info.srcUrl ? "image" : "link", url: url.href, source };
    if (!info.srcUrl && "linkText" in info && typeof info.linkText === "string" && info.linkText)
      entry.content.title = info.linkText;
  }
  return entry;
}
async function handle(intent: Intent) {
  const stamp = revision;
  if (intent.inbox === "choose") {
    const ids = new Set(intent.tabs);
    if (ids.size !== intent.tabs.length || !ids.size || ids.size > 10)
      fail("invalid_args", "select one to ten tabs");
    const tabs = await Promise.all([...ids].map((id) => chrome.tabs.get(id)));
    return stage(tabs.map(page), stamp);
  }
  const { items, handoff, live } = await load();
  if (intent.inbox === "revoke") {
    await chrome.storage.session.set({ inboxItems: items.filter((r) => r.id !== intent.id) });
    return { revoked: true };
  }
  if (intent.inbox === "dismiss") {
    if (handoff?.id === intent.review) await chrome.storage.session.remove("handoff");
    return { cancelled: true };
  }
  const previous = items.filter((r) => r.review === intent.review);
  if (previous.length) return { ids: previous.map((r) => r.id) };
  await requireConnected();
  const { session, indices, full } = intent;
  const generation = Object.hasOwn(live, session) ? live[session] : undefined;
  if (
    !handoff ||
    handoff.id !== intent.review ||
    !generation ||
    handoff.choices[session] !== generation
  )
    fail("item_unavailable", "select the items and destination again");
  if (!indices.length || indices.length > 10 || new Set(indices).size !== indices.length)
    fail("invalid_args", "choose one to ten items");
  const created = Date.now();
  const incoming: Item[] = [];
  for (const index of indices) {
    const entry = handoff.entries[index];
    if (
      !entry ||
      !Number.isInteger(index) ||
      page(await chrome.tabs.get(entry.tabId)).content.source !== entry.content.source
    )
      fail("item_unavailable", "the source changed");
    const content = quote(entry.content, full);
    incoming.push({
      id: crypto.randomUUID(),
      session,
      generation,
      review: handoff.id,
      kind: content.kind,
      origin: new URL(content.source).origin,
      size: size(content),
      created,
      expires: created + lifetime,
      status: "pending",
      content,
    });
  }
  const combined = [...items, ...incoming];
  if (combined.length > 50 || size(combined) > 256 * 1024)
    fail("inbox_full", "remove earlier items or select fewer tabs");
  await requireConnected();
  if (
    (await destinations())[session] !== generation ||
    stamp !== revision ||
    handoff.expires <= Date.now()
  )
    fail("item_unavailable", "select the items and destination again");
  await chrome.storage.session.set({ inboxItems: combined, handoff: null });
  return { ids: incoming.map((r) => r.id) };
}
export function inbox(args: Args, generation: string, budget: Budget) {
  return serial(async () => {
    const start = pairing;
    await requireConnected();
    const { items } = await load();
    budget.check();
    if (pairing !== start) fail("item_unavailable", "pairing changed");
    const owned = items.filter((r) => r.generation === generation);
    if (args.cmd === "list") {
      const readable = owned.filter((r) => r.content !== undefined);
      const receipts = owned.filter((r) => r.status === "acknowledged");
      const limit = integer(args.limit, 10, 50);
      return {
        total: readable.length,
        receiptCount: receipts.length,
        receipts: receipts
          .slice(0, limit)
          .map(({ id, status, expires }) => ({ id, status, expires })),
        items: readable.slice(0, limit).map(({ id, kind, origin, size, created, expires }) => ({
          id,
          kind,
          origin,
          size,
          created,
          expires,
        })),
      };
    }
    if (!["get", "status", "ack"].includes(args.cmd ?? ""))
      fail("invalid_args", "expected list, get, status or ack");
    const item = owned.find((r) => r.id === args.id);
    if (!item || item.expires <= Date.now()) fail("item_unavailable", "item unavailable");
    if (args.cmd === "get") {
      if (!item.content) fail("item_unavailable", "item unavailable");
      item.status = "read";
      await chrome.storage.session.set({ inboxItems: items });
      await requireConnected();
      if (pairing !== start || item.expires <= Date.now())
        fail("item_unavailable", "item unavailable");
      budget.check();
      return { id: item.id, ...item.content, expires: item.expires };
    }
    if (args.cmd === "ack") {
      if (item.status === "pending") fail("unread", "read this item before acknowledging it");
      item.status = "acknowledged";
      delete item.content;
      await chrome.storage.session.set({ inboxItems: items });
    }
    return { status: item.status, expires: item.expires };
  });
}
export function startInbox() {
  if (!chrome.contextMenus) return;
  const app = chrome.runtime.getURL("app.html");
  function forgetSource(tabId: number) {
    revision++;
    if (queued >= 16) {
      void chrome.storage.session.remove("handoff");
      return;
    }
    void serial(() =>
      chrome.storage.session.get("handoff").then(async (data) => {
        const review = data.handoff as Handoff | undefined;
        if (review?.entries.some((e) => e.tabId === tabId))
          await chrome.storage.session.remove("handoff");
      }),
    );
  }
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (change.status === "loading" || change.url) forgetSource(id);
  });
  chrome.tabs.onRemoved.addListener(forgetSource);
  const sweep = () => {
    if (!queued) void serial(load);
  };
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === "activity") sweep();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes.sessions) sweep();
    if (area === "local" && (changes.token || changes.channel)) {
      revision++;
      pairing++;
      void tail.then(() => chrome.storage.session.remove(["inboxItems", "handoff", "inboxIssue"]));
    }
  });
  chrome.runtime.onMessage.addListener(
    (intent: Intent | WorkspaceReviewIntent, sender, respond) => {
      if (
        !intent ||
        typeof intent !== "object" ||
        sender.id !== chrome.runtime.id ||
        sender.url?.split("#")[0] !== app
      )
        return false;
      if ("workspaceReviewAction" in intent) {
        if (intent.workspaceReviewAction !== "cancel" && intent.workspaceReviewAction !== "approve")
          return false;
        void updateWorkspaceReview(intent).then(respond, (err: Error) =>
          respond({ error: fault(err).code }),
        );
        return true;
      }
      if (!intent.inbox) return false;
      void serial(() => handle(intent)).then(respond, (e: Error) =>
        respond({ error: fault(e).code }),
      );
      return true;
    },
  );
  const menu = "send-inbox";
  chrome.runtime.onInstalled.addListener(() => {
    void readPreferences().then(({ language }) => {
      chrome.contextMenus.create({
        id: menu,
        title: format(resolveLanguage(language), "sendToOMW"),
        contexts: ["selection", "link", "page", "image"],
        documentUrlPatterns: ["http://*/*", "https://*/*"],
      });
    });
  });
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== menu || !tab || tab.incognito || info.editable) return;
    void serial(() => stage([menuSelection(info, tab)], revision))
      .catch(async (e: Error) => {
        await chrome.storage.session.set({ inboxIssue: fault(e).code, handoff: null });
      })
      .then(() => chrome.tabs.create({ url: app + "#settings" }));
  });
  sweep();
}
