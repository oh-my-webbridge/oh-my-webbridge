import { fail, validateExtraction, type Args, type Budget, type JsonObject } from "./protocol.js";
import { ownerSession, onSessionsChanged } from "./state.js";
import type { Projection } from "./project.js";

type Snapshot = {
  id: string;
  expires: number;
  tabId: number;
  stamp: string;
  scope: string;
  type: string;
  limit: number;
  items: JsonObject[];
  warnings: JsonObject[];
  offsets: Map<string, number>;
  tokens: Map<number, string>;
};
const snapshots = new Map<string, Snapshot>();
const encoder = new TextEncoder();
const bytes = (item: object) => encoder.encode(JSON.stringify(item)).length;
function expire() {
  for (const [generation, s] of snapshots) {
    if (s.expires <= Date.now() || ownerSession(s.tabId)?.generation !== generation)
      snapshots.delete(generation);
  }
}
onSessionsChanged(expire);
export function invalidateProjection(tabId: number) {
  for (const [generation, s] of snapshots) if (s.tabId === tabId) snapshots.delete(generation);
}
function page(s: Snapshot, offset: number) {
  const items: JsonObject[] = [];
  let next = offset;
  let used = 0;
  for (const item of s.items.slice(offset, offset + s.limit)) {
    const size = bytes(item) + 1;
    if (used + size > 64000) break;
    items.push(item);
    used += size;
    next++;
  }
  const done = next === s.items.length;
  if (!done && !items.length) fail("result_too_large", "narrow the extraction root");
  let nextCursor: string | null = null;
  if (!done) {
    nextCursor = s.tokens.get(next) ?? crypto.randomUUID();
    s.offsets.set(nextCursor, next);
    s.tokens.set(next, nextCursor);
  }
  const response = {
    type: s.type,
    document: s.id,
    items,
    nextCursor,
    complete: done && !s.warnings.length,
    warnings: s.warnings,
  };
  if (bytes(response) > 65536) fail("result_too_large", "narrow the extraction root");
  return response;
}

export async function extract(
  tabId: number,
  args: Args,
  budget: Budget,
  frame: () => string,
  read: (options: Args) => Promise<Projection>,
) {
  validateExtraction(args);
  const generation = budget.generation;
  if (!generation) fail("unsupported", "use a paired profile to extract records");
  expire();
  const scope = frame();
  const old = snapshots.get(generation);
  const first = await read({});
  budget.check();
  if (args.cursor) {
    const offset = old?.offsets.get(args.cursor);
    if (
      !old ||
      snapshots.get(generation) !== old ||
      old.expires <= Date.now() ||
      offset === undefined ||
      old.scope !== scope ||
      old.tabId !== tabId ||
      old.stamp !== first.stamp ||
      frame() !== scope
    )
      fail("stale_cursor", "extract the current document again");
    return page(old, offset);
  }
  snapshots.delete(generation);
  const data = await read({ type: args.type, selector: args.selector, external: args.external });
  if (data.error) fail(data.error, "select one root in the current document");
  const after = await read({});
  budget.check();
  if (
    first.stamp !== data.stamp ||
    after.stamp !== first.stamp ||
    frame() !== scope ||
    ownerSession(tabId)?.generation !== generation
  )
    fail("stale_document", "the document changed during extraction");
  const snapshot: Snapshot = {
    id: crypto.randomUUID(),
    expires: Date.now() + 60000,
    tabId,
    scope,
    stamp: first.stamp,
    type: args.type!,
    limit: args.limit ?? 20,
    items: data.items,
    warnings: data.warnings,
    offsets: new Map(),
    tokens: new Map(),
  };
  const result = page(snapshot, 0);
  if (result.nextCursor) {
    if (snapshots.size >= 16) snapshots.delete(snapshots.keys().next().value!);
    snapshots.set(generation, snapshot);
    setTimeout(expire, 60000);
  }
  return result;
}
