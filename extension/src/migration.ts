import { access } from "./access.js";
import { byteSize, digest, entry, folderRows, requireBookmarks, textId } from "./bookmark-tree.js";
import { destination } from "./records.js";
import { accessEpoch, onAccessChange } from "./search.js";
import { fail, type Args, type Budget } from "./protocol.js";

export type MigrationReview = {
  id: string;
  source: string;
  destination: string;
  folder: string;
  side: "source" | "destination";
  useMatches: boolean;
  expires: number;
};
type Review = MigrationReview & {
  epoch: number;
  generation: string;
  folderId: string;
  pathKey: string;
};
export type MigrationView = {
  migrationReview?: MigrationReview;
  migrationApproved?: Pick<MigrationReview, "id" | "useMatches">;
};
const keys: (keyof MigrationView)[] = ["migrationReview", "migrationApproved"];
let current: Review | undefined;
onAccessChange(() => {
  if (!current) return;
  current = undefined;
  void chrome.storage.session.remove(keys);
});

// A report belongs to both live connections. If the daemon lost one, its
// final migration_end and close_session may never have reached this worker.
export async function resetComparisons() {
  current = undefined;
  const saved = await chrome.storage.session.get<MigrationView>(keys);
  if (saved.migrationReview || saved.migrationApproved) await chrome.storage.session.remove(keys);
}

async function permit() {
  await requireBookmarks();
  if ((await access("migration")) !== "available")
    fail("needs_permission", "allow bookmark comparison in both profiles");
}
async function confirmed(review: Review, budget: Budget) {
  await permit();
  const selected = await breadcrumb(review.folderId, budget);
  const view = await chrome.storage.session.get<MigrationView>(keys);
  if (
    selected.pathKey !== review.pathKey ||
    view.migrationReview?.id !== review.id ||
    current !== review ||
    review.expires <= Date.now() ||
    review.epoch !== accessEpoch()
  )
    fail("stale_ref", "request a new comparison");
  if (
    view.migrationApproved?.id !== review.id ||
    view.migrationApproved.useMatches !== review.useMatches
  )
    fail("approval_required", "approve the folder in each profile");
  budget.check();
  return view.migrationApproved;
}

async function breadcrumb(id: string, budget: Budget) {
  const folder = await entry(id);
  if (!folder.parentId || folder.kind !== "folder" || folder.protected || folder.managed)
    fail("invalid_args", "choose a bookmark folder below a browser root");
  const path = [{ id: folder.id, title: folder.title }];
  let parent = folder.parentId;
  while (parent) {
    budget.check();
    const row = await entry(parent);
    if (!row.parentId) {
      // Firefox exposes built-in folders as children of the root without folderType.
      if (path.length === 1) fail("invalid_args", "choose a bookmark folder below a browser root");
      break;
    }
    if (path.length >= 64 || row.managed) fail("invalid_args", "choose a shorter, unmanaged path");
    path.unshift({ id: row.id, title: row.title });
    parent = row.parentId;
  }
  return {
    folder: path.map((part) => part.title).join(" / ") + " (" + folder.id + ")",
    folderId: folder.id,
    pathKey: await digest(path),
  };
}
async function read(review: Review, budget: Budget) {
  const tree = await folderRows(review.folderId, 64, budget, 5000);
  const firefox = "getBrowserInfo" in chrome.runtime;
  const rows = tree.rows.map(({ id, parentId, index, kind, title, url }) => {
    if (kind === "folder") return { id, parentId, index, kind, title };
    if (destination(url)) return { id, parentId, index, kind, title, url };
    const internal = firefox ? url === "about:preferences" : url?.startsWith("chrome://settings/");
    return { id, parentId, index, kind: internal ? "browser" : "unresolved" };
  });
  if (byteSize(rows) > 8 * 1024 * 1024 - 1024) fail("result_too_large", "choose a smaller folder");
  return { rows, partial: tree.partial };
}

export async function migration(args: Args, generation: string, budget: Budget) {
  const { stage } = budget;
  const id = textId(args.reportId);
  if (stage === "migration_end") {
    if (current?.id === id && current.generation === generation) {
      current = undefined;
      await chrome.storage.session.remove(keys);
    }
    return { state: "closed" };
  }
  if (stage === "migration_source" || stage === "migration_destination") {
    const epoch = accessEpoch();
    await permit();
    const side = stage === "migration_source" ? "source" : "destination";
    const pair = args.folders?.[0];
    const { folder, folderId, pathKey } = await breadcrumb(
      textId(side === "source" ? pair?.from : pair?.to),
      budget,
    );
    const prior = await chrome.storage.session.get<MigrationView>("migrationReview");
    if (
      current &&
      current.id === prior.migrationReview?.id &&
      current.expires > Date.now() &&
      epoch === current.epoch
    )
      fail("busy", "finish the previous comparison");
    const review: MigrationReview = {
      id,
      source: textId(args.source),
      destination: textId(args.destination),
      useMatches: !!args.pairId,
      folder,
      side,
      expires: Date.now() + 300000,
    };
    budget.check();
    if (epoch !== accessEpoch()) fail("stale_ref", "request a new comparison");
    current = { ...review, generation, folderId, pathKey, epoch };
    await chrome.storage.session.remove("migrationApproved");
    await chrome.storage.session.set({ migrationReview: review });
    return { state: "approval_required" };
  }
  const review = current;
  if (!review || id !== review.id || generation !== review.generation)
    fail("stale_ref", "request a new comparison");
  const approval = await confirmed(review, budget);
  if (stage === "migration_check") return { state: "confirmed", useMatches: approval.useMatches };
  if (stage !== "migration_read") fail("unsupported", "use a paired daemon");
  const start = Date.now();
  const first = await read(review, budget);
  await confirmed(review, budget);
  const second = await read(review, budget);
  const unstable = (await digest(first)) !== (await digest(second));
  await confirmed(review, budget);
  return { ...first, start, end: Date.now(), unstable };
}
