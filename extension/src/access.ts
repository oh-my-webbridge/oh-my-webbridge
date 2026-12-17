import type { MessageKey } from "./i18n.js";

export const sources = ["tabs", "bookmarks", "history", "downloads", "reading_list"] as const;
export type Source = (typeof sources)[number];
export type Grant =
  | Source
  | "suggestions"
  | "editBookmarks"
  | "syncBookmarks"
  | "workspaces"
  | "taskTabs"
  | "pageWatch"
  | "localFiles"
  | "migration"
  | "downloadRecords";
export type Access = "disabled" | "available" | "needs_permission" | "unsupported";
export const labels: Record<Grant, MessageKey> = {
  tabs: "searchTabs",
  bookmarks: "searchBookmarks",
  history: "searchHistory",
  downloads: "searchDownloads",
  reading_list: "searchList",
  suggestions: "suggestBookmarks",
  editBookmarks: "editBookmarks",
  syncBookmarks: "syncBookmarks",
  workspaces: "savedWorkspaces",
  taskTabs: "taskTabControls",
  pageWatch: "watchAccess",
  localFiles: "localFiles",
  migration: "compareAccess",
  downloadRecords: "downloadRecords",
};
export const permissions: Partial<Record<Grant, "history" | "bookmarks" | "readingList">> = {
  bookmarks: "bookmarks",
  history: "history",
  reading_list: "readingList",
};
export const accessKey = (grant: Grant) => "access." + grant;
export async function access(grant: Grant): Promise<Access> {
  if (grant === "reading_list" && "getBrowserInfo" in chrome.runtime) return "unsupported";
  const key = accessKey(grant);
  if ((await chrome.storage.local.get(key))[key] !== true) return "disabled";
  const permission = permissions[grant];
  if (permission && !(await chrome.permissions.contains({ permissions: [permission] })))
    return "needs_permission";
  if (grant === "reading_list" && !chrome.readingList) return "unsupported";
  return "available";
}

// The settings page calls this directly from a user gesture.
export async function setAccess(grant: Grant, enabled: boolean): Promise<void> {
  const permission = permissions[grant];
  if (enabled && permission && !(await chrome.permissions.request({ permissions: [permission] })))
    return;
  await chrome.storage.local.set({ [accessKey(grant)]: enabled });
  if (!enabled && permission) await chrome.permissions.remove({ permissions: [permission] });
}
