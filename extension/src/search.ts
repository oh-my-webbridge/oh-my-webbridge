import { access, sources, type Source, type Access } from "./access.js";
import { fail, type Args, type Budget } from "./protocol.js";
import { collect, integer, queryOf, type Query, type RecordRow } from "./records.js";

type Status =
  | Exclude<Access, "available">
  | "failed"
  | "complete"
  | "limited"
  | "unsupported_filter";
type Match = RecordRow & { ref: string };
type Snapshot = {
  generation: string;
  key: string;
  expires: number;
  query: Query;
  statuses: Partial<Record<Source, Status>>;
  groups: Match[][];
  cursors: Map<string, number>;
};
const snapshots: Snapshot[] = [];
const accessListeners = new Set<() => void>();
export function onAccessChange(listener: () => void) {
  accessListeners.add(listener);
}

let epoch = 0;
let listening = false;
export function accessEpoch(): number {
  if (!listening) {
    const clear = () => {
      epoch++;
      snapshots.length = 0;
      for (const listener of accessListeners) listener();
    };
    chrome.permissions.onRemoved.addListener(clear);
    chrome.permissions.onAdded.addListener(clear);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (
        area === "local" &&
        Object.keys(changes).some(
          (k) => k.startsWith("access.") || k === "channel" || k === "token",
        )
      )
        clear();
    });
    listening = true;
  }
  return epoch;
}

async function read(
  source: Source,
  query: Query,
  budget: Budget,
): Promise<{ status: Status; rows: RecordRow[] }> {
  const permission = await access(source);
  if (permission !== "available") return { rows: [], status: permission };
  try {
    return await collect(source, query, budget);
  } catch {
    return { rows: [], status: "failed" };
  }
}

const rank = (title: string, query: string) => {
  const text = title.toLowerCase();
  return text === query ? 0 : text.startsWith(query) ? 1 : 2;
};
function order(a: RecordRow, b: RecordRow, query: string) {
  return (
    rank(a.title, query) - rank(b.title, query) ||
    (b.time ?? 0) - (a.time ?? 0) ||
    sources.indexOf(a.source) - sources.indexOf(b.source) ||
    a.key.localeCompare(b.key)
  );
}
function present(group: Match[]) {
  const first = group[0]!;
  const target = new URL(first.url);
  const url = target.origin + target.pathname;
  const title = first.title.includes("?") || first.title.includes("#") ? url : first.title;
  return {
    title,
    url,
    shortened: url !== first.url,
    matches: group.map(({ source, ref, ...row }) => ({
      source,
      id: ref,
      read: row.read,
      audible: row.audible,
      discarded: row.discarded,
      window: row.windowId === undefined ? undefined : "Window " + row.windowId,
      state: row.state,
    })),
  };
}

async function grants(snapshot: Snapshot) {
  for (const [source, state] of Object.entries(snapshot.statuses)) {
    if (
      (state === "complete" || state === "limited") &&
      (await access(source as Source)) !== "available"
    )
      return false;
  }
  return true;
}
export async function search(args: Args, generation: string, budget: Budget) {
  const revision = accessEpoch(),
    query = queryOf(args),
    limit = integer(args.limit, 10, 50);
  if (
    !Array.isArray(args.sources) ||
    args.sources.length === 0 ||
    args.sources.length > sources.length ||
    new Set(args.sources).size !== args.sources.length ||
    args.sources.some((s) => !sources.some((source) => s === source))
  )
    fail("invalid_args", "select one or more distinct search sources");
  const selected = sources.filter((s) => args.sources!.includes(s));
  const key = JSON.stringify([query, selected, limit]);
  let snapshot: Snapshot,
    offset = 0;
  if (args.cursor !== undefined) {
    const cursor = args.cursor;
    const hit = snapshots.find(
      (s) => s.generation === generation && s.key === key && s.cursors.has(cursor),
    );
    if (
      !hit ||
      !(await grants(hit)) ||
      hit.expires <= Date.now() ||
      !snapshots.includes(hit) ||
      revision !== epoch
    )
      fail("stale_cursor", "search again to create a new snapshot");
    snapshot = hit;
    offset = hit.cursors.get(cursor)!;
  } else {
    const results = await Promise.all(
      selected.map(async (source) => ({ source, ...(await read(source, query, budget)) })),
    );
    budget.check();
    const statuses: Snapshot["statuses"] = {};
    const items: RecordRow[] = [];
    for (const result of results) {
      statuses[result.source] = result.status;
      items.push(...result.rows);
    }
    if (!results.some((r) => r.status === "complete" || r.status === "limited"))
      fail("search_unavailable", JSON.stringify(statuses));
    const groups = new Map<string, Match[]>();
    let bytes = 0;
    for (const item of items.sort((a, b) => order(a, b, query.query))) {
      const match = { ...item, ref: crypto.randomUUID() };
      const size = new TextEncoder().encode(JSON.stringify(match)).byteLength + 2;
      if (bytes + size > 256 * 1024) {
        statuses[item.source] = "limited";
        continue;
      }
      bytes += size;
      const group = groups.get(item.url) ?? [];
      group.push(match);
      groups.set(item.url, group);
    }
    snapshot = {
      key,
      generation,
      query,
      groups: [...groups.values()],
      statuses,
      expires: Date.now() + 60000,
      cursors: new Map(),
    };
    if (!(await grants(snapshot)) || revision !== epoch)
      fail("search_unavailable", "permissions changed during search");
    if (snapshots.length === 4) snapshots.shift();
    snapshots.push(snapshot);
  }
  budget.check();
  const end = offset + limit;
  let nextCursor: string | null = null;
  if (end < snapshot.groups.length) {
    nextCursor = [...snapshot.cursors].find(([, n]) => n === end)?.[0] ?? crypto.randomUUID();
    snapshot.cursors.set(nextCursor, end);
  }
  return {
    items: snapshot.groups.slice(offset, end).map(present),
    sources: snapshot.statuses,
    partial: Object.values(snapshot.statuses).some((v) => v !== "complete"),
    nextCursor,
  };
}

export async function resolveResult(
  source: string | undefined,
  ref: string | undefined,
  generation: string,
  budget: Budget,
) {
  const revision = accessEpoch();
  for (const snapshot of snapshots) {
    if (snapshot.generation !== generation || snapshot.expires <= Date.now()) continue;
    const match = snapshot.groups.flat().find((row) => row.source === source && row.ref === ref);
    if (!match) continue;
    const { rows } = await read(match.source, snapshot.query, budget);
    budget.check();
    const current = rows.find(
      (r) =>
        r.key === match.key &&
        r.url === match.url &&
        r.title === match.title &&
        (match.source !== "downloads" || r.time === match.time),
    );
    if (
      current &&
      (await grants(snapshot)) &&
      revision === epoch &&
      snapshots.includes(snapshot) &&
      snapshot.expires > Date.now()
    )
      return { ...current, ref: match.ref };
    break;
  }
  fail("stale_result", "select a current result from this session");
}
export async function detail(args: Args, generation: string, budget: Budget) {
  const row = await resolveResult(args.source, args.searchRef, generation, budget);
  return present([row]);
}
