import { browse, byteSize, digest, requireBookmarks, textId, type Entry } from "./bookmark-tree.js";
import { access } from "./access.js";
import { destination } from "./records.js";
import {
  checkFolderSize,
  commitChange,
  folderInventory,
  folderLabel,
  inventory,
  sameTree,
  simulate,
  validate,
  type Change,
  type Edit,
} from "./bookmark-plan.js";
import { accessEpoch } from "./search.js";
import { suggestionsAllowed } from "./suggestions.js";
import { releaseTemporarySessions } from "./state.js";
import { expired, fail, type Args, type Budget } from "./protocol.js";

type Plan = {
  id: string;
  generation: string;
  revision: number;
  expires: number;
  original: Entry[];
  edits: Edit[];
  changes: Change[];
  sync?: Review["sync"];
};
export type Review = {
  id: string;
  expires: number;
  changes: Change[];
  approved?: boolean;
  sync?: { folderId: string; folder: string; peer: string; links: Entry[] };
};
export type Receipt = {
  id: string;
  generation: string;
  expires: number;
  confirmed: string[];
  total: number;
  uncertain?: number;
  failed?: number;
  state: "writing" | "stopped" | "complete";
};
export type Recovery = { id: string; expires: number; records: Entry[] };
let pending: Plan | undefined;
let busy = false;
let recoverySweep: ReturnType<typeof history> | undefined;

// The other profile may have cancelled the preview while this one was offline.
// Keep local edits and recovery receipts independent of the connection.
export async function resetBookmarkSync() {
  if (pending?.sync) pending = undefined;
  await releaseTemporarySessions();
  const { bookmarkReview } = await chrome.storage.session.get<{ bookmarkReview?: Review }>(
    "bookmarkReview",
  );
  if (bookmarkReview?.sync) await chrome.storage.session.remove("bookmarkReview");
}

async function history() {
  const { bookmarkReceipts = [], bookmarkRecovery = [] } = (await chrome.storage.local.get([
    "bookmarkReceipts",
    "bookmarkRecovery",
  ])) as { bookmarkReceipts?: Receipt[]; bookmarkRecovery?: Recovery[] };
  const now = Date.now();
  const { discardRecovery, abandonEdit } = await chrome.storage.session.get([
    "discardRecovery",
    "abandonEdit",
  ]);
  let interrupted = false;
  for (const r of bookmarkReceipts) {
    if (r.state === "writing" && (r.id !== pending?.id || pending.expires <= now)) {
      r.state = "stopped";
      interrupted = true;
    }
  }
  const receipts = bookmarkReceipts.filter(
    (r) =>
      !(r.state === "stopped" && r.id === abandonEdit) &&
      (r.expires > now || r.uncertain !== undefined),
  );
  const backups = bookmarkRecovery.filter(
    (r) =>
      r.expires > now &&
      (r.id !== discardRecovery ||
        receipts.some(
          (receipt) =>
            receipt.id === r.id && (receipt.state === "writing" || receipt.uncertain !== undefined),
        )),
  );
  if (
    interrupted ||
    receipts.length !== bookmarkReceipts.length ||
    backups.length !== bookmarkRecovery.length
  )
    await chrome.storage.local.set({ bookmarkReceipts: receipts, bookmarkRecovery: backups });
  return { receipts, backups };
}

export function watchBookmarkRecovery() {
  const sweep = async () => {
    if (busy || recoverySweep) return;
    recoverySweep = history();
    try {
      await recoverySweep;
    } finally {
      recoverySweep = undefined;
    }
  };
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === "activity") void sweep();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && (changes.discardRecovery || changes.abandonEdit)) void sweep();
  });
}

function summary(receipt: Receipt) {
  const { id, confirmed, total, uncertain, failed, state } = receipt;
  return {
    previewId: id,
    state,
    confirmed,
    uncertain,
    failed,
    unattempted: total - confirmed.length - Number(uncertain !== undefined || failed !== undefined),
  };
}

async function syncAccess() {
  await requireBookmarks(true);
  if ((await access("syncBookmarks")) !== "available")
    fail("needs_permission", "enable bookmark sync in both profiles");
}

function selection(rows: Entry[], parentId: string) {
  const items = rows.filter((row) => row.parentId === parentId);
  const links = items.filter(
    (row) => row.kind === "link" && !row.protected && !row.managed && destination(row.url),
  );
  return { links, skipped: items.length - links.length };
}

async function scan(args: Args, budget: Budget) {
  const epoch = accessEpoch();
  await syncAccess();
  const id = textId(args.parentId);
  const rows = await folderInventory(id, budget.check);
  const revision = await digest(rows);
  const selected = selection(rows, id);
  await syncAccess();
  budget.check();
  if (epoch !== accessEpoch()) fail("stale_preview", "bookmark access changed");
  return { ...selected, revision };
}

async function preview(args: Args, generation: string, budget: Budget) {
  const revision = accessEpoch();
  const paired = budget.stage === "review";
  if (paired) await syncAccess();
  else await requireBookmarks(true);
  const edits = paired && args.edits?.length === 0 ? [] : await validate(args.edits, generation);
  const folderId = paired ? textId(args.parentId) : undefined;
  const original = folderId ? await folderInventory(folderId, budget.check) : await inventory();
  let sync: Review["sync"];
  if (folderId) {
    if (args.revision !== (await digest(original))) fail("stale_preview", "refresh both folders");
    const { links } = selection(original, folderId);
    for (const edit of edits)
      if (
        edit.op === "create"
          ? edit.parentId !== args.parentId || !edit.url
          : !links.some((row) => row.id === edit.id) ||
            (edit.op === "move" && edit.parentId !== args.parentId)
      )
        fail("invalid_args", "the change is outside the selected folder");
    sync = {
      folderId,
      folder: folderLabel(original, folderId),
      links,
      peer: textId(args.peerProfile),
    };
  }
  const rows = structuredClone(original);
  let creates = 0;
  const changes = edits.map((edit, index) => {
    const change = simulate(rows, edit, "new-" + index);
    if (edit.op === "create") creates++;
    if (folderId) checkFolderSize(rows, folderId, creates);
    return change;
  });
  if (byteSize(changes) > 64000) fail("result_too_large", "select fewer bookmark edits");
  budget.check();
  if (revision !== accessEpoch()) fail("stale_preview", "bookmark access changed");
  const id = paired ? textId(args.previewId) : crypto.randomUUID(),
    expires = Date.now() + 120000;
  const review: Review = { id, expires, changes, sync };
  await chrome.storage.session.set({ bookmarkReview: review });
  if (budget.signal.aborted || Date.now() >= budget.deadline) {
    await chrome.storage.session.remove("bookmarkReview");
    budget.check();
  }
  pending = { id, expires, revision, generation, original, edits, changes, sync };
  return { previewId: id, expires, changes };
}

function readPlan(plan: Plan, check: Budget["check"]) {
  return plan.sync ? folderInventory(plan.sync.folderId, check) : inventory();
}

async function verify(plan: Plan, expected: Entry[], budget: Budget) {
  if (plan.sync) await syncAccess();
  else await requireBookmarks(true);
  const actual = await readPlan(plan, budget.check);
  budget.check();
  if (plan.expires <= Date.now() || plan.revision !== accessEpoch() || !sameTree(expected, actual))
    fail("stale_preview", "review the updated bookmark tree");
}

async function approved(plan: Plan, budget: Budget) {
  const { bookmarkReview } = (await chrome.storage.session.get("bookmarkReview")) as {
    bookmarkReview?: Review;
  };
  if (bookmarkReview?.id !== plan.id) fail("stale_preview", "bookmark review was dismissed");
  if (!bookmarkReview.approved)
    fail("approval_required", "approve the changes in the extension settings");
  await verify(plan, plan.original, budget);
}

async function prepare(plan: Plan, receipts: Receipt[], backups: Recovery[], budget: Budget) {
  await approved(plan, budget);
  const receipt: Receipt = {
    id: plan.id,
    generation: plan.generation,
    state: "writing",
    total: plan.edits.length,
    confirmed: [],
    expires: Date.now() + 86400000,
  };
  const parents = new Set(
    plan.changes
      .flatMap((change) => [change.before?.parentId, change.after?.parentId])
      .filter(Boolean),
  );
  const records = plan.original.filter(
    (row) =>
      parents.has(row.parentId) ||
      parents.has(row.id) ||
      plan.sync?.links.some((link) => link.id === row.id),
  );
  const recovery = { id: plan.id, expires: receipt.expires, records };
  if (backups.length >= 50 || byteSize([recovery, ...backups]) > 6 * 1024 * 1024)
    fail("storage_full", "remove old bookmark backups in extension settings");
  receipts.unshift(receipt);
  receipts.splice(10);
  await chrome.storage.local.set({
    bookmarkRecovery: [recovery, ...backups],
    bookmarkReceipts: receipts,
  });
  if (!plan.sync) pending = undefined;
  await chrome.storage.session.remove("bookmarkReview");
  return receipt;
}

async function write(plan: Plan, receipt: Receipt, receipts: Receipt[], budget: Budget) {
  const checkpoint = () => chrome.storage.local.set({ bookmarkReceipts: receipts });
  const expected = plan.original;
  for (let i = receipt.confirmed.length; i < plan.edits.length; i++) {
    const edit = plan.edits[i]!;
    try {
      await verify(plan, expected, budget);
      if (
        edit.suggestionRef &&
        (!(await suggestionsAllowed()) || expected.some((r) => r.url === edit.url))
      )
        fail("stale_preview", "suggestion changed");
    } catch {
      receipt.failed = i;
      receipt.state = "stopped";
      await checkpoint();
      return summary(receipt);
    }
    receipt.uncertain = i;
    await checkpoint();
    try {
      budget.check();
      if (accessEpoch() !== plan.revision || Date.now() >= plan.expires)
        fail("stale_preview", "bookmark access changed");
      const id = await commitChange(plan.changes[i]!);
      simulate(expected, edit, id);
      // A disconnect stops dispatch. Finish the local receipt for the edit the browser accepted.
      const actual = await readPlan(plan, () => {
        if (Date.now() >= budget.deadline) expired();
        if (accessEpoch() !== plan.revision) fail("stale_preview", "bookmark access changed");
      });
      if (!sameTree(expected, actual))
        fail("outcome_unknown", "bookmark readback differs from the approved change");
      receipt.confirmed.push(id);
      delete receipt.uncertain;
    } catch {
      receipt.state = "stopped";
      await checkpoint();
      return summary(receipt);
    }
    await checkpoint();
    if (plan.sync && receipt.confirmed.length < plan.edits.length) return summary(receipt);
  }
  receipt.state = "complete";
  await checkpoint();
  return summary(receipt);
}

export async function bookmarks(args: Args, generation: string, budget: Budget) {
  const stage = budget.stage;
  if (!stage && !["preview", "apply", "cancel", "status"].includes(args.cmd ?? ""))
    return browse(args, generation, budget);
  if (busy) fail("busy", "another bookmark operation is running");
  busy = true;
  try {
    // A cleanup can write the same receipts as a foreground command. Wait
    // for that write before reading them, while keeping other commands out.
    if (recoverySweep) {
      await recoverySweep;
      budget.check();
    }
    await requireBookmarks();
    const { receipts, backups } = await history();
    if (stage === "scan" || stage === "sync_destination") return await scan(args, budget);
    if (pending && (pending.expires <= Date.now() || pending.revision !== accessEpoch())) {
      pending = undefined;
      await chrome.storage.session.remove("bookmarkReview");
    }
    if (stage !== "review" && args.cmd !== "preview") {
      const id = textId(args.previewId);
      const receipt = receipts.find((r) => r.id === id && r.generation === generation);
      if (receipt && !stage) return summary(receipt);
      if (
        !pending ||
        pending.id !== id ||
        pending.generation !== generation ||
        pending.revision !== accessEpoch() ||
        pending.expires <= Date.now()
      )
        fail("stale_preview", "request a new bookmark preview");
      if (!!stage !== !!pending.sync) fail("invalid_args", "use the original bookmark operation");
      if (args.cmd === "cancel" || stage === "release") {
        pending = undefined;
        await chrome.storage.session.remove("bookmarkReview");
        if (receipt?.state === "writing") {
          receipt.state = "stopped";
          await chrome.storage.local.set({ bookmarkReceipts: receipts });
        }
        return { state: "cancelled" };
      }
      if (stage === "check") {
        if (receipt) await verify(pending, pending.original, budget);
        else await approved(pending, budget);
        return { state: "verified" };
      }
      if (stage === "step") {
        if (
          !receipt ||
          receipt.state !== "writing" ||
          receipt.uncertain !== undefined ||
          receipt.confirmed.length !== args.offset
        )
          fail("outcome_unknown", "inspect the bookmark sync receipt");
        return await write(pending, receipt, receipts, budget);
      }
      if (args.cmd === "status")
        return { state: "pending", previewId: id, expires: pending.expires };
      if (receipts.some((r) => r.uncertain !== undefined))
        fail("outcome_unknown", "inspect the previous bookmark change before continuing");
      if (receipt || (stage && stage !== "prepare")) fail("stale_preview", "request a new preview");
      const plan = pending;
      const started = await prepare(plan, receipts, backups, budget);
      if (stage) return summary(started);
      return await write(plan, started, receipts, budget);
    }
    if (receipts.some((r) => r.uncertain !== undefined))
      fail("outcome_unknown", "inspect the previous bookmark change before continuing");
    if (
      pending &&
      (pending.generation !== generation || pending.sync) &&
      pending.expires > Date.now() &&
      pending.revision === accessEpoch() &&
      (receipts.some((r) => r.id === pending?.id) ||
        (await chrome.storage.session.get("bookmarkReview")).bookmarkReview)
    )
      fail("busy", "another session has a pending bookmark review");
    return await preview(args, generation, budget);
  } finally {
    busy = false;
  }
}
