import {
  daemonRunning,
  readConnection,
  readControls,
  readPreferences,
  readSkillsStatus,
  type Connection,
  type Controls,
  type InstalledSkill,
  type Preferences,
} from "@ext/status.ts";
import { readReleaseCheck, type ReleaseCheck } from "@ext/releases.ts";
import { useCallback, useEffect, useState } from "react";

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
  title: string;
  subtitle: string;
};

const pendingKeys = [
  "bookmarkReview",
  "migration",
  "fileReview",
  "tabReview",
  "watchReview",
  "workspaceReview",
  "handoff",
];

// Summarizes live review queues stored in chrome.storage.session for badges and Split Triage navigation.
export function usePendingQueues(): PendingQueueItem[] {
  const items = useStored(
    async (): Promise<PendingQueueItem[]> => {
      const data = (await chrome.storage.session.get(pendingKeys)) as Record<string, unknown>;
      const out: PendingQueueItem[] = [];
      const push = (
        id: string,
        kind: PendingQueueItem["kind"],
        value: unknown,
        fallbackTitle: string,
      ): void => {
        if (!value || typeof value !== "object") return;
        const obj = value as { approved?: boolean; session?: string; kind?: string; name?: string };
        if (obj.approved) return;
        out.push({
          id,
          kind,
          title: obj.name ?? fallbackTitle,
          subtitle: obj.session ?? kind,
        });
      };
      push("bookmarkReview", "bookmark", data.bookmarkReview, "Bookmarks");
      push("migration", "migration", data.migration, "Sync / Compare");
      push("fileReview", "file", data.fileReview, "Local files");
      push("tabReview", "tabs", data.tabReview, "Task tabs");
      push("watchReview", "watch", data.watchReview, "Scheduled watch");
      push("workspaceReview", "workspace", data.workspaceReview, "Workspace");
      push("handoff", "inbox", data.handoff, "Inbox handoff");
      return out;
    },
    pendingKeys,
    "session",
  );
  return items ?? [];
}

// Loads synced agent skill directories reported by GET /skills when paired.
export function useSkills(token: string | undefined): [InstalledSkill[] | undefined, () => void] {
  const [skills, setSkills] = useState<InstalledSkill[]>();
  const [epoch, setEpoch] = useState(0);
  const reload = useCallback(() => {
    setEpoch((n) => n + 1);
  }, []);
  useEffect(() => {
    if (!token) return;
    let active = true;
    void readSkillsStatus(token).then((entries) => {
      if (active) setSkills(entries);
    });
    return () => {
      active = false;
    };
  }, [token, epoch]);
  return [token ? skills : undefined, reload];
}

// Polls the daemon address while `active`, so a step can complete on its own.
export function useDaemon(active: boolean): boolean | undefined {
  const [running, setRunning] = useState<boolean>();
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (): Promise<void> => {
      setRunning(
        await daemonRunning(AbortSignal.any([controller.signal, AbortSignal.timeout(2000)])),
      );
      if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 1500);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active]);
  return running;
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
