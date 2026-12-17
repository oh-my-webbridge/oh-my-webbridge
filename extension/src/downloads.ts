import { access } from "./access.js";
import { destination, integer } from "./records.js";
import { resolveResult } from "./search.js";
import { fail, type Args, type Budget } from "./protocol.js";

type Selection = { generation: string; id: number; start: number; url: string; expires: number };
const selections = new Map<string, Selection>();
const basename = (d: chrome.downloads.DownloadItem) => d.filename.split(/[\\/]/u).at(-1) ?? "";
const stale = () => fail("stale_result", "select a current download");
async function requireGrant(search: boolean) {
  if (
    (await access("downloadRecords")) !== "available" ||
    (search && (await access("downloads")) !== "available")
  )
    fail("needs_permission", "enable download records and the selected source in Settings");
}
function observe() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes["access.downloadRecords"] || changes.channel || changes.token))
      selections.clear();
  });
}
let started = false;
async function inventory(args: Args, generation: string, budget: Budget) {
  if (!started) {
    observe();
    started = true;
  }
  const limit = integer(args.limit, 25, 25);
  const rows = await chrome.downloads.search({ orderBy: ["-startTime"], limit: 101 });
  await requireGrant(false);
  budget.check();
  const items = [];
  for (const d of rows.slice(0, 100)) {
    const start = Date.parse(d.startTime);
    if (d.incognito || !destination(d.url) || !Number.isFinite(start)) continue;
    if (items.length === limit) return { items, limited: true };
    if (selections.size >= 200) selections.delete(selections.keys().next().value!);
    const id = crypto.randomUUID();
    selections.set(id, { generation, id: d.id, url: d.url, start, expires: Date.now() + 120000 });
    items.push({
      id,
      name: basename(d).slice(0, 256),
      startTime: d.startTime,
      bytesReceived: d.bytesReceived,
      totalBytes: d.totalBytes >= 0 ? d.totalBytes : null,
      state: d.state,
    });
  }
  return { items, limited: rows.length > 100 };
}
async function selected(args: Args, generation: string, budget: Budget): Promise<Selection> {
  if (args.searchRef) {
    const match = await resolveResult("downloads", args.searchRef, generation, budget);
    if (match.time === undefined) return stale();
    return {
      id: Number(match.key),
      start: match.time,
      url: match.url,
      generation,
      expires: Date.now() + 120000,
    };
  }
  const saved = selections.get(args.id!);
  if (!saved || saved.generation !== generation || saved.expires <= Date.now()) return stale();
  return saved;
}
async function current(s: Selection) {
  const [d] = await chrome.downloads.search({ id: s.id });
  if (
    !d ||
    d.incognito ||
    d.url !== s.url ||
    Date.parse(d.startTime) !== s.start ||
    !destination(d.url)
  )
    return stale();
  return d;
}

const denied = { state: "denied", visits: [] };
async function nearby(s: Selection, filename: string) {
  if ((await access("history")) !== "available") return denied;
  const startTime = s.start - 600000;
  const matches = await chrome.history
    .search({
      text: "",
      startTime,
      endTime: s.start,
      maxResults: 101,
    })
    .catch(async (cause: Error) => {
      if ((await access("history")) !== "available") return undefined;
      fail("browser_error", "read nearby history: " + cause.message);
    });
  if (!matches) return denied;
  const visits = [];
  const host = new URL(s.url).hostname;
  for (const h of matches.slice(0, 100)) {
    const page = destination(h.url);
    const time = h.lastVisitTime;
    if (!page || time === undefined || time < startTime || time > s.start) continue;
    const reason =
      page.hostname === host
        ? "host"
        : filename && page.pathname.endsWith("/" + encodeURIComponent(filename))
          ? "filename"
          : undefined;
    if (reason) visits.push({ origin: page.origin, reason, msBefore: s.start - time });
  }
  visits.sort((a, b) => a.msBefore - b.msBefore);
  return { state: matches.length > 100 ? "limited" : "complete", visits: visits.slice(0, 3) };
}

export async function downloads(args: Args, generation: string, budget: Budget) {
  const fromSearch = args.searchRef !== undefined;
  if (args.cmd === "list") {
    await requireGrant(false);
    return inventory(args, generation, budget);
  }
  if (
    args.cmd !== "source" ||
    fromSearch === (args.id !== undefined) ||
    typeof (args.searchRef ?? args.id) !== "string" ||
    !(args.searchRef ?? args.id) ||
    (args.includeHistory !== undefined && typeof args.includeHistory !== "boolean")
  )
    fail("invalid_args", "select one download by id or searchRef");
  await requireGrant(fromSearch);
  const s = await selected(args, generation, budget);
  const file = await current(s);
  const history = args.includeHistory
    ? await nearby(s, basename(file))
    : { state: "skipped", visits: [] };
  const live = await current(s);
  await requireGrant(fromSearch);
  if (Date.now() >= s.expires || (!fromSearch && selections.get(args.id!) !== s)) return stale();
  const allowed = args.includeHistory && (await access("history")) === "available";
  budget.check();
  return {
    transfer: new URL(live.url).origin,
    referrer: destination(live.referrer)?.origin ?? null,
    history: args.includeHistory && !allowed ? denied : history,
  };
}
