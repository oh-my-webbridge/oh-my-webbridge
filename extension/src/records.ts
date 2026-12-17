import { fail, type Args, type Budget } from "./protocol.js";
import type { Source } from "./access.js";

export type RecordRow = {
  source: Source;
  key: string;
  url: string;
  title: string;
  time?: number;
  audible?: boolean;
  discarded?: boolean;
  windowId?: number;
  read?: boolean;
  state?: string;
};
export type Query = { query: string; start?: number; end?: number; host?: string };

export function destination(raw?: string): URL | undefined {
  if (!raw || raw.length > 8192 || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password)
    return url;
}

export function integer(value: number | undefined, initial: number, max: number): number {
  if (value === undefined) return initial;
  if (!Number.isInteger(value) || value < 1 || value > max)
    fail("invalid_args", "expected an integer in 1–" + max);
  return value;
}

export function hostname(host: string): string {
  if (
    typeof host !== "string" ||
    !host ||
    host.length > 253 ||
    destination("https://" + host)?.hostname !== host.toLowerCase()
  )
    fail("invalid_args", "expected an exact hostname");
  return host.toLowerCase();
}

export function queryOf(args: Args): Query {
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  if (!query || Array.from(query).length > 256)
    fail("invalid_args", "query must contain 1–256 characters");
  const host = args.host === undefined ? undefined : hostname(args.host);
  const utc = (date?: string) => {
    if (date === undefined) return;
    if (typeof date !== "string" || !date.endsWith("Z") || !Number.isFinite(Date.parse(date)))
      fail("invalid_args", "use a UTC timestamp ending in Z");
    return Date.parse(date);
  };
  const start = utc(args.start),
    end = utc(args.end);
  if (start !== undefined && end !== undefined && start >= end)
    fail("invalid_args", "start must precede end");
  return { query, host, start, end };
}

export async function collect(source: Source, q: Query, budget: Budget, limit = 200) {
  const rows: RecordRow[] = [];
  let limited = false;
  function add(
    key: string | number,
    url: string | undefined,
    title: string | undefined,
    fields: Partial<
      Pick<RecordRow, "time" | "audible" | "discarded" | "windowId" | "read" | "state">
    >,
  ) {
    const full = destination(url);
    if (!full || (q.host && q.host !== full.hostname)) return;
    const time = fields.time;
    if (q.start !== undefined || q.end !== undefined) {
      if (time === undefined || !Number.isFinite(time)) {
        limited = true;
        return;
      }
      if ((q.start !== undefined && time < q.start) || (q.end !== undefined && time >= q.end))
        return;
    }
    if (
      !(title ?? "").toLowerCase().includes(q.query) &&
      !full.href.toLowerCase().includes(q.query)
    )
      return;
    rows.push({
      source,
      key: String(key),
      title: (title ?? "").slice(0, 512),
      url: full.href,
      ...fields,
    });
  }
  function bounded<T>(items: T[]) {
    if (items.length > limit) limited = true;
    return items.slice(0, limit);
  }
  switch (source) {
    case "tabs":
      if (q.start !== undefined || q.end !== undefined)
        return { rows, status: "unsupported_filter" as const };
      for (const t of bounded(await chrome.tabs.query({ windowType: "normal" }))) {
        if (!t.incognito && t.id !== undefined)
          add(t.id, t.url, t.title, {
            audible: t.audible,
            discarded: t.discarded,
            windowId: t.windowId,
          });
      }
      break;
    case "bookmarks":
      for (const b of bounded(await chrome.bookmarks.search(q.query)))
        add(b.id, b.url, b.title, { time: b.dateAdded });
      break;
    case "history": {
      const endTime = q.end ?? Date.now(),
        startTime = q.start ?? endTime - 7 * 86400000;
      if (startTime >= endTime || endTime - startTime > 90 * 86400000)
        return { rows, status: "unsupported_filter" as const };
      const inRange = (time?: number): time is number =>
        time !== undefined && time >= startTime && time < endTime;
      let remaining = 5000;
      for (const h of bounded(
        await chrome.history.search({ text: q.query, startTime, endTime, maxResults: limit + 1 }),
      )) {
        if (inRange(h.lastVisitTime)) {
          add(h.id, h.url, h.title, { time: h.lastVisitTime });
          continue;
        }
        // lastVisitTime covers the URL's entire history, including later visits.
        const url = destination(h.url);
        if (!url || (q.host && q.host !== url.hostname)) continue;
        if (!remaining) {
          limited = true;
          continue;
        }
        budget.check();
        const visits = await chrome.history.getVisits({ url: url.href });
        if (visits.length > remaining) limited = true;
        let latest: number | undefined;
        for (const { visitTime } of visits.slice(0, remaining)) {
          remaining--;
          if (inRange(visitTime) && (latest === undefined || visitTime > latest))
            latest = visitTime;
        }
        if (latest !== undefined) add(h.id, h.url, h.title, { time: latest });
      }
      break;
    }
    case "downloads":
      for (const d of bounded(
        await chrome.downloads.search({ limit: limit + 1, orderBy: ["-startTime"] }),
      )) {
        if (!d.incognito)
          add(d.id, d.url, d.filename.split(/[\\/]/u).at(-1), {
            state: d.state,
            time: Date.parse(d.startTime),
          });
      }
      break;
    case "reading_list":
      for (const b of bounded(await chrome.readingList.query({})))
        add(b.url, b.url, b.title, { read: b.hasBeenRead, time: b.creationTime });
      break;
  }
  return { rows, status: limited ? ("limited" as const) : ("complete" as const) };
}
