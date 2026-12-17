import { access } from "./access.js";
import { destination, hostname, integer } from "./records.js";
import { accessEpoch } from "./search.js";
import { fail, type Args, type Budget } from "./protocol.js";

const selected = new Map<
  string,
  { url: string; generation: string; revision: number; expires: number }
>();
export async function suggestionsAllowed() {
  return (
    (await access("suggestions")) === "available" &&
    (await access("history")) === "available" &&
    (await access("bookmarks")) === "available"
  );
}

export async function savedAddresses() {
  const nodes = await chrome.bookmarks.getTree();
  const saved = new Set<string>();
  const stack = nodes.slice();
  for (let i = 0; stack.length; i++) {
    if (i >= 2000) return;
    const node = stack.pop()!;
    const url = destination(node.url);
    if (url) saved.add(url.href);
    if (node.children) {
      if (node.children.length + stack.length + i + 1 > 2000) return;
      stack.push(...node.children);
    }
  }
  return saved;
}

export async function suggestionURL(ref: string, generation: string) {
  const entry = selected.get(ref);
  if (
    !entry ||
    entry.generation !== generation ||
    entry.expires <= Date.now() ||
    !(await suggestionsAllowed())
  )
    fail("stale_result", "select a current suggestion");
  const saved = await savedAddresses();
  if (!saved || entry.revision !== accessEpoch() || entry.expires <= Date.now())
    fail("stale_result", "bookmark coverage or permissions changed");
  return saved.has(entry.url) ? undefined : entry.url;
}

export async function suggest(args: Args, generation: string, budget: Budget) {
  if (
    args.excludeHosts !== undefined &&
    (!Array.isArray(args.excludeHosts) || args.excludeHosts.length > 100)
  )
    fail("invalid_args", "select up to 100 hosts to exclude");
  const excludedSites = new Set(args.excludeHosts?.map(hostname));
  const days = integer(args.days, 30, 90),
    minDays = integer(args.minDays, Math.min(3, days), days),
    limit = integer(args.limit, 10, 20);
  const revision = accessEpoch();
  if (!(await suggestionsAllowed()))
    fail("search_unavailable", "enable suggestions, history and bookmarks in this profile");
  const today = new Date();
  const endTime = today.setHours(0, 0, 0, 0);
  const startTime = today.setDate(today.getDate() - days);
  const calendar = new Intl.DateTimeFormat("en-CA", { dateStyle: "short" });
  const interval = {
    start: new Date(startTime).toISOString(),
    end: new Date(endTime).toISOString(),
    timeZone: calendar.resolvedOptions().timeZone,
  };
  const saved = await savedAddresses();
  if (!saved) return { items: [], partial: true, reason: "bookmark_limit", interval };
  const candidates = await chrome.history.search({ text: "", startTime, endTime, maxResults: 201 });
  let remaining = 5000,
    partial = candidates.length > 200;
  const rows: { url: string; days: number; latest: number }[] = [];
  for (const entry of candidates.slice(0, 200)) {
    budget.check();
    const url = destination(entry.url);
    if (
      !url ||
      url.href.includes("?") ||
      url.href.includes("#") ||
      saved.has(url.href) ||
      excludedSites.has(url.hostname)
    )
      continue;
    if (!remaining) {
      partial = true;
      break;
    }
    const visits = await chrome.history.getVisits({ url: url.href });
    if (visits.length > remaining) partial = true;
    const dates = new Set<string>();
    let latest = 0;
    for (const visit of visits.slice(0, remaining)) {
      remaining--;
      const time = visit.visitTime;
      if (time !== undefined && time >= startTime && time < endTime) {
        dates.add(calendar.format(time));
        latest = Math.max(time, latest);
      }
    }
    if (dates.size >= minDays) rows.push({ url: url.href, days: dates.size, latest });
  }
  if (!(await suggestionsAllowed()) || revision !== accessEpoch())
    fail("search_unavailable", "permissions changed during scan");
  budget.check();
  rows.sort((a, b) => b.days - a.days || b.latest - a.latest || a.url.localeCompare(b.url));
  const items = rows.slice(0, limit).map(({ url, days }) => {
    const ref = crypto.randomUUID();
    if (selected.size >= 80) selected.delete(selected.keys().next().value!);
    selected.set(ref, { url, generation, revision, expires: Date.now() + 60000 });
    return { url, days, ref };
  });
  return { items, interval, partial, lowerBounds: partial };
}
