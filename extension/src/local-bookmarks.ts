import { sessionGenerations } from "./state.js";
import { access } from "./access.js";
import { byteSize, digest, entry, requireBookmarks, textId, type Entry } from "./bookmark-tree.js";
import { folderInventory, folderLabel } from "./bookmark-plan.js";
import { accessEpoch, onAccessChange } from "./search.js";
import { fail, type Args, type Budget } from "./protocol.js";

type Option = { candidateId: string; url: string; size: number; modified: number };
type Report = {
  items: { bookmarkId: string; status: string; candidates: Option[]; more: boolean }[];
  partial: boolean;
  visited: number;
  skipped: number;
  inaccessible: number;
};
type Link = { bookmarkId: string; url: string };
export type FileReviewState = {
  id: string;
  session: string;
  folder: string;
  expires: number;
  links: Link[];
  report?: Report;
  choice?: string;
};
type Review = FileReviewState & {
  folderId: string;
  generation: string;
  epoch: number;
  revision: string;
  original: Map<string, Entry>;
};
let current: Review | undefined;
let busy = false;
export type FileReviewView = {
  fileReview?: FileReviewState;
  fileGrant?: { id: string; source: string; search: string };
  fileApproved?: string;
  fileSelected?: string;
};
const keys: (keyof FileReviewView)[] = ["fileReview", "fileGrant", "fileApproved", "fileSelected"];
export function watchFileReviews() {
  const expire = () => {
    if (!current) return;
    if (
      current.expires <= Date.now() ||
      current.epoch !== accessEpoch() ||
      sessionGenerations([current.session])[current.session] !== current.generation
    ) {
      current = undefined;
      void chrome.storage.session.remove(keys);
    }
  };
  onAccessChange(expire);
  chrome.alarms.onAlarm.addListener(expire);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes.sessions) expire();
    if (
      area === "session" &&
      changes.fileReview?.oldValue &&
      !changes.fileReview.newValue &&
      current?.id === (changes.fileReview.oldValue as FileReviewState).id
    )
      current = undefined;
  });
}
const stale = (): never => fail("stale_preview", "start a new local bookmark inspection");
async function allowed(edit = false) {
  await requireBookmarks(edit);
  if ((await access("localFiles")) !== "available")
    fail("needs_permission", "allow local bookmark repair in Settings");
}
async function confirm(review: Review, budget: Budget, edit = false) {
  await allowed(edit);
  const view = await chrome.storage.session.get<FileReviewView>(keys);
  budget.check();
  if (
    current !== review ||
    view.fileReview?.id !== review.id ||
    review.epoch !== accessEpoch() ||
    Date.now() >= review.expires
  )
    stale();
  if (view.fileGrant?.id !== review.id)
    fail("approval_required", "select the directories in Settings");
  if (
    edit &&
    (!review.choice || view.fileSelected !== review.choice || view.fileApproved !== review.choice)
  )
    fail("approval_required", "approve the replacement in Settings");
  return view.fileGrant;
}
async function checkFolder(review: Review, budget: Budget) {
  let matches = false;
  try {
    const rows = await folderInventory(review.folderId, budget.check);
    matches = (await digest(rows)) === review.revision;
    if (!matches) stale();
  } finally {
    if (!matches && current === review) {
      current = undefined;
      await chrome.storage.session.remove(keys);
    }
  }
}

function view(review: Review): FileReviewState {
  const { id, session, folder, expires, links, report, choice } = review;
  return { id, session, folder, expires, links, report, choice };
}

export async function localBookmarks(
  args: Args,
  generation: string,
  budget: Budget,
  session: string,
) {
  if (busy) fail("busy", "another local bookmark operation is running");
  busy = true;
  try {
    return await runLocalBookmarks(args, generation, budget, session);
  } finally {
    busy = false;
  }
}

async function runLocalBookmarks(args: Args, generation: string, budget: Budget, session: string) {
  const { cmd, inspectionId, bookmarkId, candidateId } = args;
  if (!budget.stage) fail("unsupported", "use a paired daemon for file inspection");
  if (cmd === "prepare") {
    const epoch = accessEpoch();
    await allowed();
    const folderId = textId(args.folderId);
    const rows = await folderInventory(folderId, budget.check);
    const original = new Map<string, Entry>();
    const links: Link[] = [];
    for (const row of rows) {
      if (
        row.parentId !== folderId ||
        row.protected ||
        row.managed ||
        !row.url?.startsWith("file:")
      )
        continue;
      const bookmarkId = crypto.randomUUID();
      original.set(bookmarkId, row);
      links.push({ bookmarkId, url: row.url });
    }
    if (!links.length) fail("not_found", "choose a folder containing file bookmarks");
    if (links.length > 100 || byteSize(links) > 128 * 1024)
      fail("result_too_large", "select up to 100 local bookmarks in a smaller folder");
    const review: Review = {
      id: crypto.randomUUID(),
      session,
      folderId,
      folder: folderLabel(rows, folderId),
      expires: Date.now() + 600000,
      links,
      generation,
      epoch,
      revision: await digest(rows),
      original,
    };
    budget.check();
    if (epoch !== accessEpoch()) return stale();
    if (
      current &&
      current.generation !== generation &&
      current.expires > Date.now() &&
      (await chrome.storage.session.get<FileReviewView>("fileReview")).fileReview?.id === current.id
    )
      fail("busy", "close the previous file review in Settings");
    current = review;
    await chrome.storage.session.remove(keys);
    await chrome.storage.session.set({ fileReview: view(review) });
    return { inspectionId: review.id, expires: review.expires, count: links.length };
  }
  const review = current;
  if (!review || review.id !== inspectionId || generation !== review.generation) return stale();
  if (cmd === "cancel") {
    current = undefined;
    await chrome.storage.session.remove(keys);
    return { state: "cancelled" };
  }
  const grant = await confirm(review, budget, cmd === "apply");
  await checkFolder(review, budget);
  if (budget.stage === "file_input") {
    await confirm(review, budget, cmd === "apply");
    return { source: grant.source, search: grant.search, links: review.links };
  }
  if (budget.stage === "file_choices") {
    const report = args.data as Report;
    await confirm(review, budget);
    review.report = report;
    await chrome.storage.session.set({ fileReview: view(review) });
    await confirm(review, budget);
    return {
      inspectionId,
      visited: report.visited,
      skipped: report.skipped,
      inaccessible: report.inaccessible,
      partial: report.partial,
      items: report.items.map(({ bookmarkId, status, more, candidates }) => ({
        bookmarkId,
        status,
        more,
        candidates: candidates.map((c) => ({ candidateId: c.candidateId, reason: "filename" })),
      })),
    };
  }
  const { fileSelected } = await chrome.storage.session.get<FileReviewView>("fileSelected");
  if (cmd === "selection") {
    const item = review.report?.items.find((row) =>
      row.candidates.some((c) => c.candidateId === fileSelected),
    );
    if (!item) fail("approval_required", "choose a replacement in Settings");
    await confirm(review, budget);
    return { inspectionId, bookmarkId: item.bookmarkId, candidateId: fileSelected };
  }
  if (fileSelected !== candidateId)
    fail("approval_required", "preview the file selected in Settings");
  const old = bookmarkId && review.original.get(bookmarkId);
  const selected = review.report?.items
    .find((item) => item.bookmarkId === bookmarkId)
    ?.candidates.find((c) => c.candidateId === candidateId);
  if (!old || !selected || !selected.url.startsWith("file:///")) return stale();
  if (cmd === "preview") {
    review.choice = candidateId;
    await chrome.storage.session.remove("fileApproved");
    await chrome.storage.session.set({ fileReview: view(review) });
    return { inspectionId, bookmarkId, candidateId, state: "approval_required" };
  }
  if (cmd !== "apply" || review.choice !== candidateId) return stale();
  const backup = { before: old, after: selected.url, at: Date.now() };
  const previous = await chrome.storage.local.get("fileBackup");
  await chrome.storage.local.set({ fileBackup: backup });
  try {
    await confirm(review, budget, true);
    await checkFolder(review, budget);
    await confirm(review, budget, true);
  } catch (error) {
    if (previous.fileBackup === undefined) await chrome.storage.local.remove("fileBackup");
    else await chrome.storage.local.set({ fileBackup: previous.fileBackup });
    throw error;
  }
  current = undefined;
  try {
    await chrome.bookmarks.update(old.id, { url: selected.url });
    const saved = await entry(old.id);
    if (
      saved.url !== selected.url ||
      saved.parentId !== old.parentId ||
      saved.title !== old.title ||
      saved.index !== old.index
    )
      return { state: "outcome_unknown" };
    return { state: "address_verified", opened: false };
  } catch {
    return { state: "outcome_unknown" };
  } finally {
    await chrome.storage.session.remove(keys);
  }
}
