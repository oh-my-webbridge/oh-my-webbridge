import type { Review, Recovery, Receipt } from "@ext/bookmarks.ts";
import type { Entry } from "@ext/bookmark-tree.ts";
import { useState, useEffect } from "react";
import { ArrowLeftRight, BookmarkCheck, ChevronRight, Folder, Plus } from "lucide-react";
import { ReviewBar, ReviewResult, ReviewSheet } from "@/components/review-sheet";
import { SiteIcon } from "@/components/site-icon";
import { Collapsible, CollapsibleTrigger, CollapsiblePanel } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { useStored } from "@/lib/extension";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";

function RecordView({
  label,
  item,
  path,
  added,
}: {
  label?: string;
  item: Entry;
  path?: string[];
  added?: boolean;
}) {
  const folder = path?.filter(Boolean).join(" / ");
  return (
    <div className={cn("flex items-start gap-3 py-3", added && "bg-(--omw-primary-tint) px-3")}>
      <span className="min-w-5 text-xs leading-5 tabular-nums text-muted-foreground">
        {added ? <Plus className="size-4 text-foreground" aria-hidden /> : item.index + 1}
      </span>
      <div className="min-w-0 flex-1">
        {label && (
          <p className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{label}</span>
            {folder && <bdi>{folder}</bdi>}
          </p>
        )}
        <div className="flex items-start gap-2.5">
          {item.url ? (
            <SiteIcon className="mt-0.5" url={item.url} />
          ) : (
            <Folder aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0 flex-1">
            <bdi className="font-medium">{item.title}</bdi>
            {item.url && (
              <p className="mt-0.5 select-all font-mono text-xs text-muted-foreground" dir="ltr">
                {item.url}
              </p>
            )}
          </div>
        </div>
      </div>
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
    <section className="space-y-3 border border-border bg-(--omw-rail) p-4 text-sm">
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

const readReview = () => chrome.storage.session.get<{ bookmarkReview?: Review }>("bookmarkReview");

async function respond(id: string, approve: boolean) {
  const { bookmarkReview: active } = await readReview();
  if (active?.id !== id || active.approved || active.expires <= Date.now()) return;
  if (approve) await chrome.storage.session.set({ bookmarkReview: { ...active, approved: true } });
  else await chrome.storage.session.remove("bookmarkReview");
}

export function Approval() {
  const { t } = useI18n();
  const review = useStored(readReview, ["bookmarkReview"], "session")?.bookmarkReview;
  const [expired, setExpired] = useState("");
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(() => setExpired(review.id), Math.max(0, review.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [review]);
  if (!review || expired === review.id) return null;
  return (
    <ReviewSheet key={review.id} id="bookmark-review" title={t("reviewBookmarks")}>
      {review.sync && (
        <div className="space-y-4">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-5 gap-y-2">
            <dt className="text-muted-foreground">{t("syncFolder")}</dt>
            <dd className="flex items-start gap-2 font-medium">
              <Folder className="mt-0.5 size-4 shrink-0" aria-hidden />
              <bdi>{review.sync.folder}</bdi>
            </dd>
            <dt className="text-muted-foreground">{t("syncWith")}</dt>
            <dd className="flex items-start gap-2">
              <ArrowLeftRight className="mt-0.5 size-4 shrink-0" aria-hidden />
              <bdi>{review.sync.peer}</bdi>
            </dd>
          </dl>
          <Collapsible className="border-t" defaultOpen={review.sync.links.length <= 5}>
            <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
              <ChevronRight
                aria-hidden
                className="size-4 group-aria-expanded:rotate-90 motion-safe:transition-transform motion-safe:duration-200"
              />
              {t("beforeChange")} ({review.sync.links.length})
            </CollapsibleTrigger>
            <CollapsiblePanel className="transition-[height,opacity] ease-[cubic-bezier(0.23,1,0.32,1)] data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-opacity">
              <div className="max-h-52 divide-y overflow-y-auto px-3">
                {review.sync.links.map((item) => (
                  <RecordView key={item.id} item={item} />
                ))}
              </div>
            </CollapsiblePanel>
          </Collapsible>
          {review.changes.length === 0 && <p>{t("noBookmarkEdits")}</p>}
        </div>
      )}
      {review.changes.map((change, i) => (
        <div key={i} className={change.op === "create" ? undefined : "divide-y border-t"}>
          {change.before && (
            <RecordView item={change.before} path={change.from} label={t("beforeChange")} />
          )}
          {change.after && (
            <RecordView
              item={change.after}
              added={change.op === "create"}
              path={review.sync ? undefined : change.to}
              label={
                change.op === "create"
                  ? t("bookmarkAddAt", { position: change.after.index + 1 })
                  : t("afterChange")
              }
            />
          )}
        </div>
      ))}
      {review.approved ? (
        <ReviewBar result={<ReviewResult>{t("confirmedChanges")}</ReviewResult>} />
      ) : (
        <ReviewBar expires={review.expires}>
          <Button
            id="reject-bookmarks"
            variant="outline"
            onClick={(event) => {
              if (event.isTrusted) void respond(review.id, false);
            }}
          >
            {t("refuseChanges")}
          </Button>
          <Button
            id="approve-bookmarks"
            onClick={(event) => {
              if (event.isTrusted) void respond(review.id, true);
            }}
          >
            <BookmarkCheck aria-hidden className="size-4" />
            {t("approveChanges")}
          </Button>
        </ReviewBar>
      )}
    </ReviewSheet>
  );
}
