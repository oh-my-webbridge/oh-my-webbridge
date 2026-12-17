import type { Review, Recovery, Receipt } from "@ext/bookmarks.ts";
import type { Entry } from "@ext/bookmark-tree.ts";
import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";

function RecordView({ label, item, path }: { label: string; item: Entry; path?: string[] }) {
  return (
    <div className="break-words text-sm">
      <div className="text-muted-foreground text-xs">
        {label} · {path?.join(" / ")} · #{item.index + 1}
      </div>
      <bdi>{item.title}</bdi>
      {item.url && (
        <p className="break-all font-mono text-xs" dir="ltr">
          {item.url}
        </p>
      )}
    </div>
  );
}

export function RecoveryList() {
  const { t } = useI18n();
  const [backups, setBackups] = useState<Recovery[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  useEffect(() => {
    let active = true;
    const load = async () => {
      const { bookmarkRecovery = [], bookmarkReceipts = [] } = (await chrome.storage.local.get([
        "bookmarkRecovery",
        "bookmarkReceipts",
      ])) as { bookmarkRecovery?: Recovery[]; bookmarkReceipts?: Receipt[] };
      if (active) {
        setBackups(bookmarkRecovery.filter((b) => b.expires > Date.now()));
        setReceipts(bookmarkReceipts);
      }
    };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && (changes.bookmarkRecovery || changes.bookmarkReceipts)) void load();
    };
    chrome.storage.onChanged.addListener(changed);
    void load();
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, []);
  const uncertain = receipts.find((r) => r.state === "stopped" && r.uncertain !== undefined);
  if (!backups.length && !uncertain) return null;
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      {uncertain && (
        <details>
          <summary>{t("inspectBookmarkEdit")}</summary>
          <p>
            {uncertain.id} #{uncertain.uncertain! + 1}
          </p>
          <Button
            variant="outline"
            onClick={(event) => {
              if (event.isTrusted) void chrome.storage.session.set({ abandonEdit: uncertain.id });
            }}
          >
            {t("abandonBookmarkEdit")}
          </Button>
        </details>
      )}
      <details>
        <summary>
          {t("bookmarkBackups")} ({backups.length})
        </summary>
        {backups.map((backup) => (
          <div className="space-y-2 border-t py-2" key={backup.id}>
            <p className="break-all font-mono text-xs">{backup.id}</p>
            <p>
              {t("backupExpires")} {new Date(backup.expires).toLocaleString()}
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={(event) => {
                  if (!event.isTrusted) return;
                  const file = new Blob([JSON.stringify({ version: 1, ...backup })], {
                    type: "application/json",
                  });
                  const link = document.createElement("a");
                  link.href = URL.createObjectURL(file);
                  link.download = "bookmarks-" + backup.id + ".json";
                  link.click();
                  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
                }}
              >
                {t("saveBackup")}
              </Button>
              <Button
                variant="outline"
                disabled={receipts.some(
                  (r) => r.id === backup.id && (r.state === "writing" || r.uncertain !== undefined),
                )}
                onClick={(event) => {
                  if (event.isTrusted)
                    void chrome.storage.session.set({ discardRecovery: backup.id });
                }}
              >
                {t("deleteBackup")}
              </Button>
            </div>
          </div>
        ))}
      </details>
    </section>
  );
}

export function Approval() {
  const { t } = useI18n();
  const [review, setReview] = useState<Review>();
  useEffect(() => {
    let active = true;
    const load = async () => {
      const { bookmarkReview } = (await chrome.storage.session.get("bookmarkReview")) as {
        bookmarkReview?: Review;
      };
      if (active)
        setReview(
          bookmarkReview && bookmarkReview.expires > Date.now() ? bookmarkReview : undefined,
        );
    };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "session" && changes.bookmarkReview) void load();
    };
    chrome.storage.onChanged.addListener(changed);
    void load();
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, []);
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(() => setReview(undefined), Math.max(0, review.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [review]);
  if (!review) return null;
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4">
      <h2 className="font-medium">{t("reviewBookmarks")}</h2>
      {review.sync && (
        <div className="space-y-1 text-sm">
          <p>
            {t("syncFolder")} <bdi>{review.sync.folder}</bdi>
          </p>
          <p>
            {t("syncWith")} <bdi>{review.sync.peer}</bdi>
          </p>
          <details>
            <summary>
              {t("beforeChange")} ({review.sync.links.length})
            </summary>
            {review.sync.links.map((item) => (
              <RecordView key={item.id} item={item} label={review.sync!.folder} />
            ))}
          </details>
          {review.changes.length === 0 && <p>{t("noBookmarkEdits")}</p>}
        </div>
      )}
      {review.changes.map((change, i) => (
        <div key={i} className="space-y-2 border-t py-2">
          {change.before && (
            <RecordView item={change.before} path={change.from} label={t("beforeChange")} />
          )}
          {change.after && (
            <RecordView item={change.after} path={change.to} label={t("afterChange")} />
          )}
        </div>
      ))}
      {review.approved ? (
        <p role="status">{t("confirmedChanges")}</p>
      ) : (
        <div className="flex gap-2">
          <Button
            id="approve-bookmarks"
            onClick={(event) => {
              if (event.isTrusted)
                void chrome.storage.session.set({ bookmarkReview: { ...review, approved: true } });
            }}
          >
            {t("approveChanges")}
          </Button>
          <Button
            id="reject-bookmarks"
            variant="outline"
            onClick={() => void chrome.storage.session.remove("bookmarkReview")}
          >
            {t("refuseChanges")}
          </Button>
        </div>
      )}
    </section>
  );
}
