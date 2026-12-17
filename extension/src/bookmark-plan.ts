import { type Entry, byteSize, children, entry, project, textId } from "./bookmark-tree.js";
import { destination } from "./records.js";
import { fail, type Args, type Budget } from "./protocol.js";
import { suggestionURL } from "./suggestions.js";

export type Edit = NonNullable<Args["edits"]>[number];
export type Change = {
  op: Edit["op"];
  before?: Entry;
  after?: Entry;
  from?: string[];
  to?: string[];
};

export async function inventory() {
  const result: Entry[] = [];
  const queue = await chrome.bookmarks.getTree();
  for (let head = 0; head < queue.length; head++) {
    const node = queue[head]!;
    const row = project(node);
    if (head === 0 || node.parentId === queue[0]?.id) row.protected = true;
    result.push(row);
    if (queue.length + (node.children?.length ?? 0) > 2000)
      fail("result_too_large", "bookmark review requires a complete scan of up to 2000 entries");
    if (node.children) queue.push(...node.children);
  }
  if (byteSize(result) > 2 * 1024 * 1024) fail("result_too_large", "bookmark review exceeds 2 MiB");
  return result;
}
const node = (rows: Entry[], id?: string) => {
  const row = rows.find((item) => item.id === textId(id));
  if (!row) fail("stale_ref", "bookmark is unavailable");
  return row;
};
function folder(rows: Entry[], id?: string) {
  const item = node(rows, id);
  if (!item.parentId || item.kind !== "folder" || item.managed)
    fail("invalid_args", "select a writable folder");
  return item;
}
function path(rows: Entry[], record: Entry) {
  const titles: string[] = [];
  let current = record;
  while (current.parentId) {
    current = node(rows, current.parentId);
    if (current.managed || titles.length > 100)
      fail("invalid_args", "folder path is protected or too deep");
    titles.unshift(current.title);
  }
  return titles;
}
export function folderLabel(rows: Entry[], id: string) {
  const selected = node(rows, id);
  const names = [...path(rows, selected), selected.title].filter(Boolean);
  return names.join(" / ") + " (" + selected.id + ")";
}

export function checkFolderSize(rows: Entry[], id: string, creates = 0) {
  if (rows.filter((row) => row.parentId === id).length > 2000)
    fail("result_too_large", "choose a folder with up to 2000 direct entries");
  // Allow for a browser-assigned ID and dateAdded on each new link.
  if (byteSize(rows) + creates * 288 > 2 * 1024 * 1024)
    fail("result_too_large", "folder review exceeds 2 MiB");
}

export async function folderInventory(id: string, check: Budget["check"]) {
  const rows: Entry[] = [];
  let current: string | undefined = id;
  while (current) {
    check();
    let row: Entry;
    try {
      row = await entry(current);
    } catch {
      fail("stale_preview", "the selected bookmark path is unavailable");
    }
    if (
      row.kind !== "folder" ||
      row.managed ||
      (current === id && row.protected) ||
      rows.length > 100
    )
      fail("invalid_args", "select a writable folder below a browser root");
    rows.unshift(row);
    current = row.parentId;
  }
  if (rows.length < 3) fail("invalid_args", "choose a folder below a browser root");
  check();
  let items: Entry[];
  try {
    items = await children(id);
  } catch {
    fail("stale_preview", "the selected bookmark folder is unavailable");
  }
  check();
  const result = rows.concat(items);
  checkFolderSize(result, id);
  return result;
}
const siblings = (rows: Entry[], id?: string) =>
  rows.filter((r) => r.parentId === id).sort((a, b) => a.index - b.index);
function title(value?: string) {
  if (typeof value !== "string" || value.length > 1024 || !value.trim())
    fail("invalid_args", "enter a bookmark title of up to 1024 characters");
  return value;
}
function address(value?: string) {
  const url = typeof value === "string" ? destination(value) : undefined;
  if (!url) fail("invalid_args", "expected a public HTTP or HTTPS address");
  return url.href;
}
const fields: Record<Edit["op"], string[]> = {
  create: ["op", "parentId", "index", "url", "title", "suggestionRef"],
  rename: ["op", "id", "title"],
  move: ["op", "id", "parentId", "index"],
  update: ["op", "id", "url", "title"],
  remove: ["op", "id"],
};
export async function validate(edits: Args["edits"], generation: string) {
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > 25)
    fail("invalid_args", "review 1–25 edits at once");
  const ids = new Set<string>();
  const checked: Edit[] = [];
  for (const edit of edits) {
    if (
      !edit ||
      typeof edit !== "object" ||
      typeof edit.op !== "string" ||
      !Object.hasOwn(fields, edit.op) ||
      Object.keys(edit).some((k) => !fields[edit.op].includes(k))
    )
      fail("invalid_args", "invalid bookmark edit");
    if (edit.op !== "create") {
      const id = textId(edit.id);
      if (ids.has(id)) fail("invalid_args", "a bookmark can appear in only one edit");
      ids.add(id);
    }
    if (edit.suggestionRef !== undefined) {
      if (edit.url !== undefined) fail("invalid_args", "choose a suggestion or an address");
      const url = await suggestionURL(textId(edit.suggestionRef), generation);
      if (!url) fail("stale_result", "the suggested link is already bookmarked");
      checked.push({ ...edit, url });
    } else checked.push(edit);
  }
  if (checked.some((edit) => edit.parentId !== undefined && ids.has(edit.parentId)))
    fail("invalid_args", "a destination cannot also be edited");
  return checked;
}

// Apply the requested order to an in-memory copy. The index always refers
// to the siblings left after removing the moving entry.
export function simulate(rows: Entry[], edit: Edit, id: string): Change {
  const { op } = edit;
  const item = op === "create" ? undefined : node(rows, edit.id);
  if (
    item &&
    (item.protected ||
      item.managed ||
      item.kind === "separator" ||
      (item.kind === "link" && !destination(item.url)))
  )
    fail("invalid_args", "protected or unsupported bookmark");
  const before = item ? { ...item } : undefined;
  const from = item ? path(rows, item) : undefined;
  if (op === "remove" && item) {
    if (rows.some((row) => row.parentId === item.id))
      fail("invalid_args", "only empty folders can be removed");
    rows.splice(rows.indexOf(item), 1);
    siblings(rows, item.parentId).forEach((r, index) => (r.index = index));
    return { op, before, from };
  }
  let after: Entry;
  if (op === "move" || op === "create") {
    const parent = folder(rows, edit.parentId);
    path(rows, parent);
    if (item) {
      for (
        let p: Entry | undefined = parent;
        p;
        p = p.parentId ? node(rows, p.parentId) : undefined
      )
        if (p.id === item.id) fail("invalid_args", "a folder cannot contain itself");
      rows.splice(rows.indexOf(item), 1);
      siblings(rows, item.parentId).forEach((r, index) => (r.index = index));
    }
    const list = siblings(rows, parent.id);
    const index = edit.index === undefined ? list.length : edit.index;
    if (!Number.isInteger(index) || index < 0 || index > list.length)
      fail("invalid_args", "invalid destination index");
    after = item ?? {
      id,
      title: title(edit.title),
      kind: edit.url === undefined ? "folder" : "link",
      url: edit.url === undefined ? undefined : address(edit.url),
      protected: false,
      managed: false,
      index,
    };
    after.parentId = parent.id;
    list.splice(index, 0, after);
    list.forEach((r, i) => (r.index = i));
    rows.push(after);
  } else {
    if (!item) fail("invalid_args", "missing edit target");
    after = item;
    if (op === "rename") after.title = title(edit.title);
    else if (op === "update" && after.kind === "link") {
      after.url = address(edit.url);
      if (edit.title !== undefined) after.title = title(edit.title);
    } else fail("invalid_args", "URL updates require a bookmark");
  }
  return { op, before, from, after: { ...after }, to: path(rows, after) };
}
export function sameTree(a: Entry[], b: Entry[]) {
  const byId = new Map(b.map((row) => [row.id, row]));
  return (
    a.length === b.length &&
    a.every((row) => {
      const found = byId.get(row.id);
      return (
        found &&
        found.index === row.index &&
        found.parentId === row.parentId &&
        found.title === row.title &&
        found.url === row.url &&
        found.kind === row.kind &&
        found.managed === row.managed &&
        found.protected === row.protected
      );
    })
  );
}
export async function commitChange(change: Change) {
  const { op, before, after } = change;
  if (op === "remove") {
    await chrome.bookmarks.remove(before!.id);
    return before!.id;
  }
  const { id, parentId, index, title, url } = after!;
  switch (op) {
    case "create":
      return (await chrome.bookmarks.create({ parentId, index, title, ...(url ? { url } : {}) }))
        .id;
    case "move": {
      const advance =
        !("getBrowserInfo" in chrome.runtime) &&
        before?.parentId === parentId &&
        before !== undefined &&
        before.index < index;
      await chrome.bookmarks.move(id, { parentId, index: index + (advance ? 1 : 0) });
      break;
    }
    case "rename":
      await chrome.bookmarks.update(id, { title });
      break;
    case "update":
      await chrome.bookmarks.update(id, before?.title === title ? { url } : { title, url });
      break;
  }
  return id;
}
