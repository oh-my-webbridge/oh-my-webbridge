import { access } from "./access.js";
import { destination } from "./records.js";
import { accessEpoch } from "./search.js";
import { getSession, type Session } from "./state.js";
import { actionArgKeys, fail, fault, type Args, type Command, type Budget } from "./protocol.js";

type Page = { url: string; title: string };
type Workspace = {
  id: string;
  revision: number;
  name: string;
  group: string;
  pages: Page[];
  version: 1;
};
export type WorkspaceReview = {
  id: string;
  generation: string;
  session: string;
  expires: number;
  epoch: number;
  kind: "save" | "restore" | "delete";
  snapshot: Workspace;
  tabIds?: number[];
};
type Receipt = {
  planId: string;
  generation: string;
  count: number;
  ordinals: number[];
  state: "opening" | "complete" | "stopped" | "outcome_unknown";
  created: number[];
  opened: number[];
  next: number;
  deadline: number;
  uncertain?: number;
  failure?: string;
};
type Navigate = (command: Command, budget: Budget) => Promise<object>;
const bytes = (value: object) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const key = (generation: string) => "workspaceRun." + generation;
let editing = false;

async function records() {
  const { workspaces = [] } = await chrome.storage.local.get<{ workspaces?: Workspace[] }>(
    "workspaces",
  );
  return workspaces;
}
function summary(row: Workspace) {
  return {
    name: row.name,
    id: row.id,
    revision: row.revision,
    count: row.pages.length,
    bytes: bytes(row),
  };
}
async function requireAccess() {
  if ((await access("workspaces")) !== "available")
    fail("needs_permission", "enable saved workspaces in extension settings");
}
async function pages(session: Session, ids?: number[]) {
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 32 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !Number.isInteger(id) || !session.tabs.includes(id))
  )
    fail("invalid_args", "select 1–32 distinct task-owned tabs");
  const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
  return tabs.map((tab) => {
    const url = destination(tab.url);
    if (!url || tab.incognito || tab.pendingUrl || !tab.id || !session.tabs.includes(tab.id))
      fail("stale_ref", "select an owned HTTP or HTTPS tab");
    return { url: url.href, title: tab.title ?? url.hostname };
  });
}
function empty(session: Session) {
  if (session.tabs.length || session.borrowed.length)
    fail("session_not_empty", "restore into an empty task");
}

async function preview(
  args: Args,
  session: Session,
  name: string,
  generation: string,
  budget: Budget,
  rows: Workspace[],
) {
  const epoch = accessEpoch();
  let snapshot: Workspace;
  const kind = args.cmd === "preview" ? "save" : args.cmd === "plan" ? "restore" : "delete";
  if (kind === "save") {
    if (typeof args.name !== "string" || !args.name.trim() || args.name.length > 100)
      fail("invalid_args", "name the workspace in 1–100 characters");
    const label = args.name.trim();
    const current = rows.find((r) => r.name === label);
    if (
      args.revision !== current?.revision ||
      (current && args.id !== current.id) ||
      (!current && args.id !== undefined)
    )
      fail("stale_revision", "select the current workspace ID and revision");
    if (!current && rows.length >= 20) fail("storage_full", "remove a workspace first");
    snapshot = {
      id: current?.id ?? crypto.randomUUID(),
      version: 1,
      revision: (current?.revision ?? 0) + 1,
      name: label,
      group: session.title,
      pages: await pages(session, args.tabIds),
    };
  } else {
    const stored = rows.find((r) => r.id === args.id);
    if (!stored || stored.revision !== args.revision)
      fail("stale_revision", "select the current workspace revision");
    if (kind === "restore") empty(session);
    snapshot = stored;
  }
  if (
    snapshot.version !== 1 ||
    !snapshot.pages.length ||
    snapshot.pages.length > 32 ||
    bytes(snapshot) > 65536 ||
    snapshot.pages.some((p) => !destination(p.url))
  )
    fail("invalid_args", "select up to 32 HTTP or HTTPS pages within 64 KiB");
  const { workspaceReview: old } = await chrome.storage.session.get<{
    workspaceReview?: WorkspaceReview;
  }>("workspaceReview");
  if (old && old.generation !== generation && old.expires > Date.now() && old.epoch === epoch)
    fail("busy", "finish the pending workspace review");
  budget.check();
  if (epoch !== accessEpoch()) fail("stale_preview", "workspace access changed");
  const review: WorkspaceReview = {
    id: crypto.randomUUID(),
    generation,
    session: name,
    epoch,
    expires: Date.now() + 120000,
    kind,
    snapshot,
    tabIds: args.tabIds,
  };
  await chrome.storage.session.set({ workspaceReview: review });
  return {
    ...(kind === "restore" ? { planId: review.id } : { previewId: review.id }),
    expires: review.expires,
    pages: snapshot.pages.map((p, i) => ({ ordinal: i, origin: new URL(p.url).origin })),
  };
}
async function consume(
  args: Args,
  session: Session,
  generation: string,
  budget: Budget,
  rows: Workspace[],
) {
  const { workspaceReview: r, workspaceSelection: approval } = await chrome.storage.session.get<{
    workspaceReview?: WorkspaceReview;
    workspaceSelection?: { id: string; indices: number[] };
  }>(["workspaceReview", "workspaceSelection"]);
  if (
    !r ||
    r.generation !== generation ||
    r.id !== (args.cmd === "restore" ? args.planId : args.previewId) ||
    r.kind !== args.cmd ||
    r.expires <= Date.now() ||
    r.epoch !== accessEpoch()
  )
    fail("stale_preview", "request a new workspace review");
  if (approval?.id !== r.id || !approval.indices.length)
    fail("approval_required", "approve the pages in the extension settings");
  const snapshot = r.snapshot;
  const current = rows.find((row) => row.id === snapshot.id || row.name === snapshot.name);
  if (
    (current && current.id !== snapshot.id) ||
    (current?.revision ?? 0) !== snapshot.revision - Number(r.kind === "save")
  )
    fail("stale_revision", "review the current workspace");
  if (r.kind === "save") {
    const live = await pages(session, r.tabIds);
    if (
      live.length !== snapshot.pages.length ||
      live.some(
        (page, i) => page.url !== snapshot.pages[i]?.url || page.title !== snapshot.pages[i]?.title,
      )
    )
      fail("stale_preview", "a tab changed before saving");
  } else if (r.kind === "restore") empty(session);
  // Checkboxes can be toggled in any order. Keep the original positions,
  // including separate positions for repeated URLs.
  const ordinals = snapshot.pages.flatMap((_, i) => (approval.indices.includes(i) ? [i] : []));
  if (!ordinals.length || ordinals.length !== approval.indices.length)
    fail("invalid_args", "select pages for this workspace");
  await requireAccess();
  budget.check();
  if (r.epoch !== accessEpoch() || r.expires <= Date.now()) fail("stale_preview", "review expired");
  await chrome.storage.session.remove(["workspaceReview", "workspaceSelection"]);
  const record = { ...snapshot, pages: ordinals.map((i) => snapshot.pages[i]!) };
  if (r.kind === "restore") {
    const receipt: Receipt = {
      planId: r.id,
      generation,
      count: ordinals.length,
      ordinals,
      state: "opening",
      created: [],
      opened: [],
      next: 0,
      deadline: Date.now() + 35000,
    };
    await chrome.storage.session.set({
      [key(generation)]: { receipt, snapshot: record, epoch: r.epoch },
    });
    opening.set(generation, receipt.deadline);
    return { ...receipt, accepted: true };
  }
  const next = rows.filter((row) => row.id !== snapshot.id);
  if (r.kind === "save") next.push(record);
  await chrome.storage.local.set({ workspaces: next });
  return r.kind === "save" ? summary(record) : { deleted: snapshot.id };
}
type Run = { receipt: Receipt; snapshot?: Workspace; epoch: number };
async function running(generation: string) {
  const field = key(generation);
  const record = (await chrome.storage.session.get<Record<string, Run>>(field))[field];
  if (record?.receipt.state === "opening" && record.receipt.deadline < Date.now()) {
    record.receipt.state = "outcome_unknown";
    delete record.snapshot;
    await chrome.storage.session.set({ [field]: record });
  }
  return record;
}

async function openOne(
  run: Run,
  cmd: Command,
  session: Session,
  budget: Budget,
  execute: Navigate,
) {
  const { receipt: r, snapshot } = run;
  if (
    !snapshot ||
    r.state !== "opening" ||
    r.uncertain !== undefined ||
    cmd.args?.offset !== r.next
  )
    fail("outcome_unknown", "inspect workspace status");
  const save = () => chrome.storage.session.set({ [key(r.generation)]: run });
  try {
    await requireAccess();
    if (
      run.epoch !== accessEpoch() ||
      session.borrowed.length ||
      session.tabs.length !== r.next ||
      session.tabs.some((tab, i) => tab !== r.opened[i])
    )
      fail("stale_session", "the task tab set changed");
    const page = snapshot.pages[r.next];
    if (!page || !destination(page.url)) fail("invalid_args", "invalid workspace URL");
    r.uncertain = r.next;
    r.deadline = budget.deadline + 5000;
    await save();
    budget.check();
    const result = await execute(
      {
        session: cmd.session,
        action: "navigate",
        args: { url: page.url, newTab: true, group_title: snapshot.group },
      },
      {
        ...budget,
        tabCreated: async (tabId) => {
          r.created.push(tabId);
          await save();
        },
      },
    );
    if (
      !("tabId" in result) ||
      typeof result.tabId !== "number" ||
      result.tabId !== r.created[r.next] ||
      !session.tabs.includes(result.tabId)
    )
      fail("outcome_unknown", "inspect task tabs");
    r.opened.push(result.tabId);
    r.next++;
    delete r.uncertain;
    r.deadline = Date.now() + 35000;
    if (r.next === r.count) r.state = "complete";
  } catch (e) {
    r.failure = fault(e as Error).code;
    r.state = r.uncertain === undefined ? "stopped" : "outcome_unknown";
  }
  if (r.state !== "opening") {
    delete run.snapshot;
    opening.delete(r.generation);
  } else opening.set(r.generation, r.deadline);
  await save();
  return r;
}

async function workspace(cmd: Command, budget: Budget, execute: Navigate) {
  const generation = budget.generation;
  if (!generation) fail("unsupported", "workspaces require a paired profile");
  const args = cmd.args ?? {};
  if (
    !args ||
    Array.isArray(args) ||
    typeof args !== "object" ||
    Object.keys(args).some((k) => !actionArgKeys.workspace!.includes(k))
  )
    fail("invalid_args", "unexpected workspace argument");
  const session = await getSession(cmd.session);
  const run = await running(generation);
  if (args.cmd === "restore" || args.cmd === "status") {
    if (run && run.receipt.planId === args.planId) {
      if (budget.stage === "open") return openOne(run, cmd, session, budget, execute);
      return run.receipt;
    }
    if (args.cmd === "status" || budget.stage !== "begin")
      fail("outcome_unknown", "inspect the current task tabs");
  }
  await requireAccess();
  if (editing || run?.receipt.state === "opening") fail("busy", "workspace operation in progress");
  editing = true;
  try {
    const rows = await records();
    switch (args.cmd) {
      case "list":
        return { items: rows.map(summary) };
      case "preview":
      case "plan":
      case "delete_preview":
        return await preview(args, session, cmd.session, generation, budget, rows);
      case "save":
      case "restore":
      case "delete":
        return await consume(args, session, generation, budget, rows);
      default:
        fail("invalid_args", "unknown workspace command");
    }
  } finally {
    editing = false;
  }
}
const opening = new Map<string, number>();
export function routeWorkspace(cmd: Command, budget: Budget, execute: Navigate) {
  if (cmd.action === "workspace") return workspace(cmd, budget, execute);
  if (
    budget.generation &&
    cmd.action !== "close_session" &&
    (opening.get(budget.generation) ?? 0) > Date.now()
  )
    fail("busy", "wait for the workspace restore or close this task");
}

export function watchWorkspaces() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes.token || changes.channel || changes["access.workspaces"])) {
      if (
        (changes.token && changes.token.oldValue !== changes.token.newValue) ||
        (changes.channel && !changes.channel.newValue)
      )
        void chrome.storage.local.remove("workspaces");
      void chrome.storage.session.remove(["workspaceReview", "workspaceSelection"]);
    }
    if (area === "session" && changes.sessions) {
      const previous = changes.sessions.oldValue as Record<string, Session> | undefined;
      const current = changes.sessions.newValue as Record<string, Session> | undefined;
      for (const [name, s] of Object.entries(previous ?? {})) {
        if (!s.generation || current?.[name]?.generation === s.generation) continue;
        opening.delete(s.generation);
        void chrome.storage.session.remove(key(s.generation));
        void chrome.storage.session
          .get<{ workspaceReview?: WorkspaceReview }>("workspaceReview")
          .then(({ workspaceReview }) => {
            if (workspaceReview?.generation === s.generation)
              return chrome.storage.session.remove(["workspaceReview", "workspaceSelection"]);
          });
      }
    }
  });
}
