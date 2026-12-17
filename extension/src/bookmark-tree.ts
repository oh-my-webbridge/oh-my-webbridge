import { access } from "./access.js";
import { destination, integer } from "./records.js";
import { fail, type Args, type Budget } from "./protocol.js";
import { accessEpoch } from "./search.js";

type Node = chrome.bookmarks.BookmarkTreeNode & { type?: string };
export type Entry = {
  id: string;
  parentId?: string;
  index: number;
  kind: "folder" | "link" | "separator";
  title: string;
  url?: string;
  protected: boolean;
  managed: boolean;
  dateAdded?: number;
};

export function project(b: Node): Entry {
  return {
    id: b.id,
    parentId: b.parentId,
    index: b.index ?? 0,
    kind: b.type === "separator" ? "separator" : b.url !== undefined ? "link" : "folder",
    title: b.title,
    url: b.url,
    protected: !b.parentId || !!b.folderType || !!b.unmodifiable,
    managed: !!b.unmodifiable,
    dateAdded: b.dateAdded,
  };
}
export function visible(row: Entry, full = false) {
  const { url, ...info } = row;
  const href = destination(url);
  if (!href) return url === undefined ? info : { ...info, title: "", blocked: true };
  return full ? { ...info, url: href.href } : info;
}
export async function requireBookmarks(edit = false) {
  if (
    (await access("bookmarks")) !== "available" ||
    (edit && (await access("editBookmarks")) !== "available")
  )
    fail("needs_permission", "check bookmark access in this profile");
}
export function byteSize(value: object): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export async function digest(value: object) {
  const data = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
}
export async function children(parentId: string) {
  return (await chrome.bookmarks.getChildren(parentId)).map(project);
}
export async function entry(id: string) {
  const node = (await chrome.bookmarks.get(id))[0];
  if (!node) fail("stale_ref", "bookmark is unavailable");
  return project(node);
}
export function textId(value?: string) {
  if (typeof value !== "string" || !value || value.length > 256)
    fail("invalid_args", "expected a bookmark ID");
  return value;
}

export async function folderRows(root: string, depth: number, budget: Budget, limit = 2000) {
  const tree = (await chrome.bookmarks.getSubTree(root))[0];
  if (!tree?.children) fail("invalid_args", "select a folder");
  const rows: Entry[] = [];
  const paths = new Map<string, string[]>();
  const stack = [{ tree, level: 0, path: [] as string[] }];
  let partial = false;
  while (stack.length) {
    budget.check();
    const next = stack.pop()!;
    const row = project(next.tree);
    if (next.level !== 0) {
      if (rows.length >= limit) {
        partial = true;
        break;
      }
      rows.push(row);
      paths.set(row.id, next.path);
    }
    if (next.level >= depth) {
      if (next.tree.children?.length) partial = true;
      continue;
    }
    const items = next.tree.children ?? [];
    const room = Math.min(items.length, limit - rows.length + 1);
    if (room < items.length) partial = true;
    const path = [...next.path, row.title];
    for (let i = room - 1; i >= 0; i--)
      stack.push({ tree: items[i]!, level: next.level + 1, path });
  }
  return { rows, paths, partial };
}

type Page = { stamp: string; offset: number; expires: number };
const pages = new Map<string, Page>();
export async function browse(args: Args, generation: string, budget: Budget) {
  const revision = accessEpoch();
  await requireBookmarks();
  const limit = integer(args.limit, 25, 100);
  const depth = integer(args.depth, 5, 5);
  for (const flag of [args.fullUrls, args.foldersOnly, args.paths])
    if (flag !== undefined && typeof flag !== "boolean")
      fail("invalid_args", "expected boolean display options");
  const { cursor, ...options } = args;
  let rows: Entry[] = [];
  let paths = new Map<string, string[]>();
  let partial = false;
  let root: string | undefined;
  switch (args.cmd) {
    case "roots": {
      const tree = await chrome.bookmarks.getTree();
      rows = tree.flatMap((node) => node.children ?? [node]).map(project);
      break;
    }
    case "get":
      rows = [await entry(textId(args.id))];
      break;
    case "children":
      rows = await children(textId(args.parentId));
      break;
    case "tree":
    case "search":
    case "recent":
    case "duplicates":
    case "stats": {
      root = textId(args.parentId);
      ({ rows, paths, partial } = await folderRows(root, depth, budget));
      break;
    }
    default:
      fail("invalid_args", "unknown bookmark command");
  }
  const complete = rows.length <= 2000 && !partial;
  rows = rows.slice(0, 2000);
  const stamp = await digest([generation, revision, options, rows]);
  await requireBookmarks();
  budget.check();
  if (revision !== accessEpoch()) fail("stale_cursor", "bookmark access changed");
  if (args.cmd === "stats")
    return {
      complete,
      links: rows.filter((r) => r.kind === "link").length,
      folders: rows.filter((r) => r.kind === "folder").length,
    };
  if (args.foldersOnly) rows = rows.filter((r) => r.kind === "folder");
  if (args.cmd === "search") {
    if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 256)
      fail("invalid_args", "enter a search query");
    const query = args.query.toLowerCase();
    rows = rows.filter(
      (r) =>
        r.title.toLowerCase().includes(query) ||
        destination(r.url)?.href.toLowerCase().includes(query),
    );
  }
  if (args.cmd === "recent") rows.sort((a, b) => (b.dateAdded ?? 0) - (a.dateAdded ?? 0));
  const duplicates = new Map<string, Entry[]>();
  if (args.cmd === "duplicates") {
    for (const row of rows) {
      if (!row.url || !destination(row.url)) continue;
      const group = duplicates.get(row.url) ?? [];
      group.push(row);
      duplicates.set(row.url, group);
    }
    rows = [...duplicates.values()].filter((group) => group.length > 1).flat();
  }
  let offset = 0;
  if (cursor !== undefined) {
    const page = pages.get(cursor);
    if (!page || page.stamp !== stamp || page.expires <= Date.now())
      fail("stale_cursor", "refresh the bookmark folder");
    offset = page.offset;
  }
  const items: object[] = [];
  for (const row of rows.slice(offset, offset + limit)) {
    const group = duplicates.get(row.url ?? "");
    const item = {
      ...visible(row, args.fullUrls),
      path: args.paths ? paths.get(row.id) : undefined,
      group: group?.[0]?.id,
    };
    if (byteSize([...items, item]) > 65000) break;
    items.push(item);
  }
  if (!items.length && offset < rows.length)
    fail("result_too_large", "bookmark exceeds the response limit");
  let nextCursor: string | null = null;
  if (offset + items.length < rows.length) {
    if (pages.size >= 64) pages.delete(pages.keys().next().value!);
    nextCursor = crypto.randomUUID();
    pages.set(nextCursor, { stamp, offset: offset + items.length, expires: Date.now() + 60000 });
  }
  return { items, complete, reason: complete ? undefined : "scan_limit", nextCursor };
}
