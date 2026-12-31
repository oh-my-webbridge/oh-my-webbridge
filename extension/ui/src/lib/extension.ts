import type { Review } from "@ext/bookmarks.ts";
import type { MessageKey } from "@ext/i18n.ts";
import type { Handoff } from "@ext/inbox.ts";
import type { FileReviewView } from "@ext/local-bookmarks.ts";
import type { MigrationView } from "@ext/migration.ts";
import type { TabReview } from "@ext/task-tabs.ts";
import type { WatchReview } from "@ext/watch.ts";
import type { WorkspaceReview } from "@ext/workspace.ts";
import {
  readDaemonStatus,
  readConnection,
  readControls,
  readPreferences,
  readSkillsStatus,
  type Connection,
  type Controls,
  type DaemonStatus,
  type InstalledSkill,
  type Preferences,
} from "@ext/status.ts";
import { readReleaseCheck, type ReleaseCheck } from "@ext/releases.ts";
import { useEffect, useRef, useState } from "react";

// Re-reads a value whenever one of the storage keys it depends on changes.
export function useStored<T>(
  read: () => Promise<T>,
  keys: string[],
  area: "local" | "session",
): T | undefined {
  const [value, setValue] = useState<T>();
  useEffect(() => {
    let version = 0;
    const load = async (): Promise<void> => {
      const requested = ++version;
      const next = await read();
      if (requested === version) setValue(next);
    };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, name: string): void => {
      if (name === area && keys.some((key) => key in changes)) void load();
    };
    void load();
    chrome.storage.onChanged.addListener(changed);
    return () => {
      version++;
      chrome.storage.onChanged.removeListener(changed);
    };
    // The keys and reader are fixed per call site.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return value;
}

export const useConnection = (): Connection | undefined =>
  useStored(readConnection, ["connection"], "session");
export const useControls = (): Controls | undefined =>
  useStored(readControls, ["controls"], "session");
export const usePreferences = (): Preferences | undefined =>
  useStored(readPreferences, ["preferences"], "local");
export const useReleaseCheck = (): ReleaseCheck | undefined =>
  useStored(readReleaseCheck, ["checkForReleases", "releaseCache"], "local");
export const useToken = (): string | undefined =>
  useStored(
    async () => ((await chrome.storage.local.get("token")) as { token?: string }).token ?? "",
    ["token"],
    "local",
  );

export type PendingQueueItem = {
  id: string;
  kind: "bookmark" | "migration" | "file" | "tabs" | "watch" | "workspace" | "inbox";
  title: MessageKey;
  subtitle?: string;
  expires: number;
};

// Between decisions the task scans the directories or prepares the selected preview.
export function fileReviewStatus(view: FileReviewView) {
  const file = view.fileReview;
  if (!file) return { pending: false };
  const grant = view.fileGrant?.id === file.id ? view.fileGrant : undefined;
  const choices = file.report?.items.flatMap((row) => row.candidates) ?? [];
  const selected = choices.find((item) => item.candidateId === view.fileSelected);
  const preview = selected?.candidateId === file.choice ? selected : undefined;
  const pending =
    !grant ||
    (!selected && choices.length > 0) ||
    (!!preview && view.fileApproved !== preview.candidateId);
  return { grant, selected, preview, pending };
}

type ReviewState = MigrationView &
  FileReviewView & {
    bookmarkReview?: Review;
    tabReview?: TabReview;
    approvedTabs?: string;
    watchReview?: WatchReview;
    watchApproved?: string;
    workspaceReview?: WorkspaceReview;
    workspaceSelection?: { id: string };
    handoff?: Handoff;
  };
const pendingKeys: (keyof ReviewState)[] = [
  "bookmarkReview",
  "migrationReview",
  "migrationApproved",
  "fileReview",
  "fileGrant",
  "fileApproved",
  "fileSelected",
  "tabReview",
  "approvedTabs",
  "watchReview",
  "watchApproved",
  "workspaceReview",
  "workspaceSelection",
  "handoff",
];

async function readPending(): Promise<PendingQueueItem[]> {
  const data = await chrome.storage.session.get<ReviewState>(pendingKeys);
  const {
    bookmarkReview: bookmark,
    migrationReview: migration,
    migrationApproved,
    fileReview: file,
    tabReview: tabs,
    watchReview: watch,
    workspaceReview: workspace,
    handoff,
  } = data;
  const items: PendingQueueItem[] = [];
  const add = (
    kind: PendingQueueItem["kind"],
    title: MessageKey,
    review: { id: string; expires: number; session?: string },
    subtitle = review.session,
    expires = review.expires,
  ): void => {
    items.push({ id: `${kind}:${review.id}`, kind, title, subtitle, expires });
  };
  if (bookmark && !bookmark.approved)
    add("bookmark", "reviewBookmarks", bookmark, bookmark.sync?.folder);
  if (
    migration &&
    (migrationApproved?.id !== migration.id ||
      migrationApproved.useMatches !== migration.useMatches)
  )
    add("migration", "compareAccess", migration, migration.folder);
  if (file && fileReviewStatus(data).pending) add("file", "localFiles", file);
  if (tabs && tabs.id !== data.approvedTabs) add("tabs", "taskTabControls", tabs);
  if (watch && watch.id !== data.watchApproved)
    add("watch", "watchAccess", watch, watch.session, watch.validUntil);
  if (workspace && workspace.id !== data.workspaceSelection?.id)
    add("workspace", "savedWorkspaces", workspace);
  if (handoff) add("inbox", "sendTask", handoff);
  return items;
}

// A review can expire without another storage change.
export function usePendingQueues(): PendingQueueItem[] {
  const items = useStored(readPending, pendingKeys, "session");
  const [now, setNow] = useState(Date.now);
  const pending = items?.filter((item) => item.expires > now) ?? [];
  const expires = Math.min(...pending.map((item) => item.expires));
  useEffect(() => {
    if (!Number.isFinite(expires)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires, now]);
  return pending;
}

type SkillList = {
  token: string;
  entries?: InstalledSkill[];
  error?: "skillsUnavailable" | "skillsRefreshFailed";
  loading: boolean;
};

export function useSkills(token: string | undefined) {
  const [list, setList] = useState<SkillList>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    request.current = controller;
    void readSkillsStatus(token, controller.signal).then((entries) => {
      if (!controller.signal.aborted)
        setList({
          token,
          entries,
          loading: false,
          error: entries ? undefined : "skillsUnavailable",
        });
    });
    return () => controller.abort();
  }, [token]);
  const current = list?.token === token ? list : undefined;
  return {
    entries: current?.entries,
    error: current?.error,
    loading: current?.loading ?? !!token,
    refresh: async (): Promise<boolean> => {
      const signal = request.current?.signal;
      if (!token || !current || current.loading || !signal || signal.aborted) return false;
      setList({ ...current, loading: true, error: undefined });
      const entries = await readSkillsStatus(token, signal, true);
      if (signal.aborted) return false;
      setList({
        token,
        entries,
        loading: false,
        error: entries ? undefined : "skillsRefreshFailed",
      });
      return !!entries;
    },
  };
}

// Polls the daemon address while `active`, so a step can complete on its own.
export function useDaemon(active: boolean): DaemonStatus | undefined {
  const [status, setStatus] = useState<DaemonStatus>();
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (): Promise<void> => {
      const next = await readDaemonStatus(
        AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
      );
      if (controller.signal.aborted) return;
      setStatus(next);
      timer = setTimeout(() => void poll(), 1500);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active]);
  return active ? status : undefined;
}

// The active tab of the last focused window, read when the page opens.
export function useActiveTab(): chrome.tabs.Tab | undefined {
  const [tab, setTab] = useState<chrome.tabs.Tab>();
  useEffect(() => {
    const load = async (): Promise<void> => {
      const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
      const [active] = await chrome.tabs.query({ active: true, windowId: window.id });
      setTab(active);
    };
    void load();
  }, []);
  return tab;
}

// Only Firefox provides runtime.getBrowserInfo.
export const isFirefox = "getBrowserInfo" in chrome.runtime;

// Firefox runs the evaluate action only with the optional userScripts
// permission. Returns whether it is granted and a request function, which
// Firefox accepts only inside a click handler.
export function useUserScripts(): [boolean | undefined, () => void] {
  const [granted, setGranted] = useState<boolean>();
  useEffect(() => {
    if (!isFirefox) return;
    const load = async (): Promise<void> => {
      setGranted(await chrome.permissions.contains({ permissions: ["userScripts"] }));
    };
    const read = (): void => void load();
    read();
    chrome.permissions.onAdded.addListener(read);
    chrome.permissions.onRemoved.addListener(read);
    return () => {
      chrome.permissions.onAdded.removeListener(read);
      chrome.permissions.onRemoved.removeListener(read);
    };
  }, []);
  const ask = async (): Promise<void> => {
    setGranted(await chrome.permissions.request({ permissions: ["userScripts"] }));
  };
  // ask calls permissions.request before its first await, so the request
  // runs inside the click handler.
  const request = (): void => void ask();
  return [granted, request];
}
export const version = chrome.runtime.getManifest().version;

export async function setPreference<K extends keyof Preferences>(
  key: K,
  value: Preferences[K],
): Promise<void> {
  const current = await readPreferences();
  await chrome.storage.local.set({ preferences: { ...current, [key]: value } });
}

// Opens a page of this extension in a new tab and closes the popup.
export function openPage(path: string): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(path) });
  window.close();
}
