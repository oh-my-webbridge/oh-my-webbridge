import { useEffect, useState } from "react";
import type { FileReviewState } from "@ext/local-bookmarks.ts";
import { FileSearch, FileText, FolderInput, FolderOpen, Link2 } from "lucide-react";
import { ReviewBar, ReviewResult, ReviewSheet } from "@/components/review-sheet";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useStored } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";

type State = {
  fileReview?: FileReviewState;
  fileGrant?: { id: string; source: string; search: string };
  fileApproved?: string;
  fileSelected?: string;
};
type Backup = { fileBackup?: { before: { url: string }; after: string; at: number } };
const keys: (keyof State)[] = ["fileReview", "fileGrant", "fileApproved", "fileSelected"];

function CandidateAddress({ url }: { url: string }) {
  const folder = new URL("../", url).href;
  if (!url.startsWith(folder)) return url;
  return (
    <>
      <span className="text-muted-foreground">{folder}</span>
      <strong className="font-semibold">{url.slice(folder.length)}</strong>
    </>
  );
}
export function FileReview() {
  const { t, language } = useI18n();
  const view = useStored(() => chrome.storage.session.get<State>(keys), keys, "session");
  const backup = useStored(
    () => chrome.storage.local.get<Backup>("fileBackup"),
    ["fileBackup"],
    "local",
  )?.fileBackup;
  const review = view?.fileReview;
  const [expired, setExpired] = useState("");
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(() => setExpired(review.id), Math.max(0, review.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [review]);
  if (!backup && !review) return null;
  const selected = review?.report?.items
    .flatMap((row) => row.candidates)
    .find((c) => c.candidateId === view?.fileSelected);
  const preview =
    selected && selected.candidateId === review?.choice && expired !== review?.id
      ? selected
      : undefined;
  return (
    <div className="space-y-3">
      {backup && (
        <ReviewSheet
          title={t("fileBackup")}
          subtitle={new Date(backup.at).toLocaleString(language)}
        >
          <div className="space-y-2">
            <p className="select-all break-all font-mono text-xs" dir="ltr">
              {backup.before.url}
            </p>
            <p className="select-all break-all font-mono text-xs" dir="ltr">
              {backup.after}
            </p>
            <Button
              variant="outline"
              onClick={() => void chrome.storage.local.remove("fileBackup")}
            >
              {t("fileClear")}
            </Button>
          </div>
        </ReviewSheet>
      )}
      {review && (
        <ReviewSheet
          key={review.id}
          id="file-review"
          title={<bdi>{review.folder}</bdi>}
          subtitle={t("tabControlled", { session: review.session })}
        >
          {expired === review.id ? (
            <p role="alert">{t("workspaceExpired")}</p>
          ) : (
            <>
              {!view.fileGrant ? (
                <form
                  className="space-y-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!e.isTrusted || Date.now() >= review.expires) return;
                    const fields = new FormData(e.currentTarget);
                    void chrome.storage.session.set({
                      fileGrant: {
                        id: review.id,
                        source: fields.get("source"),
                        search: fields.get("search"),
                      },
                    });
                  }}
                >
                  <p className="text-xs text-muted-foreground">{t("fileNotice")}</p>
                  <label className="block space-y-1 text-sm font-medium">
                    {t("fileSource")}
                    <Input
                      name="source"
                      id="file-source"
                      dir="ltr"
                      autoComplete="off"
                      required
                      maxLength={4096}
                    />
                  </label>
                  <label className="block space-y-1 text-sm font-medium">
                    {t("fileSearch")}
                    <Input
                      name="search"
                      id="file-search"
                      dir="ltr"
                      autoComplete="off"
                      required
                      maxLength={4096}
                    />
                  </label>
                  <Button type="submit" id="file-grant">
                    <FileSearch aria-hidden className="size-4" />
                    {t("fileGrant")}
                  </Button>
                </form>
              ) : (
                <>
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 border-b pb-4">
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <FolderOpen aria-hidden className="size-4" />
                      {t("fileSource")}
                    </dt>
                    <dd dir="ltr" className="select-all font-mono text-xs">
                      {view.fileGrant.source}
                    </dd>
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <FolderInput aria-hidden className="size-4" />
                      {t("fileSearch")}
                    </dt>
                    <dd dir="ltr" className="select-all font-mono text-xs">
                      {view.fileGrant.search}
                    </dd>
                  </dl>
                  {!review.report && (
                    <p id="file-ready" role="status">
                      {t("workspaceReady")}
                    </p>
                  )}
                </>
              )}
              {review.report?.partial && <p role="alert">{t("filePartial")}</p>}
              <div className="max-h-72 divide-y overflow-y-auto">
                {review.links.map((link) => {
                  const row = review.report?.items.find(
                    (item) => item.bookmarkId === link.bookmarkId,
                  );
                  const options = row?.candidates ?? [];
                  return (
                    <div className="space-y-2 py-1" key={link.bookmarkId}>
                      <p className="text-xs text-muted-foreground">{t("fileOriginal")}</p>
                      <p
                        dir="ltr"
                        className="flex items-start gap-2 select-all break-all font-mono text-sm font-medium"
                      >
                        <FileText aria-hidden className="mt-0.5 size-4 shrink-0" />
                        <span>{link.url}</span>
                      </p>
                      {row && (
                        <p className="pt-1 text-xs text-muted-foreground">
                          {options.length ? t("fileChoices") : t("fileNone")}
                        </p>
                      )}
                      {options.map((c) => (
                        <div
                          key={c.candidateId}
                          className={cn(
                            "rounded-lg transition-colors duration-150",
                            selected === c && "bg-(--omw-primary-tint)",
                          )}
                        >
                          <label className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 rounded-lg px-3 py-2 hover:bg-accent/70">
                            <input
                              className="row-span-2 mt-0.5"
                              type="radio"
                              name="file-choice"
                              id={"file-choice-" + c.candidateId}
                              checked={selected === c}
                              onChange={(event) => {
                                if (event.nativeEvent.isTrusted && Date.now() < review.expires)
                                  void chrome.storage.session.set({
                                    fileSelected: c.candidateId,
                                    fileApproved: "",
                                  });
                              }}
                            />
                            <span dir="ltr" className="min-w-0 select-all font-mono text-sm">
                              <CandidateAddress url={c.url} />
                            </span>
                            <span className="text-xs text-muted-foreground tabular-nums">
                              <span className="font-medium text-foreground">
                                {c.size.toLocaleString(language)} B
                              </span>{" "}
                              · {new Date(c.modified).toLocaleString(language)}
                            </span>
                          </label>
                          {selected === c && review.choice !== c.candidateId && (
                            <p
                              id="file-chosen"
                              role="status"
                              className="ps-10 pb-2 text-xs text-muted-foreground"
                            >
                              {t("fileSelected")}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </>
          )}
          {preview && (
            <p className="text-xs leading-relaxed text-muted-foreground">{t("fileWarning")}</p>
          )}
          <ReviewBar
            expires={expired === review.id ? undefined : review.expires}
            result={
              preview &&
              view.fileApproved === preview.candidateId && (
                <ReviewResult id="file-approved">{t("workspaceReady")}</ReviewResult>
              )
            }
          >
            <Button
              id="file-cancel"
              variant="outline"
              onClick={() => void chrome.storage.session.remove(keys)}
            >
              {t("workspaceCancel")}
            </Button>
            {preview && view.fileApproved !== preview.candidateId && (
              <Button
                id="file-approve"
                onClick={(event) => {
                  if (event.isTrusted && Date.now() < review.expires)
                    void chrome.storage.session.set({ fileApproved: preview.candidateId });
                }}
              >
                <Link2 aria-hidden className="size-4" />
                {t("fileApprove")}
              </Button>
            )}
          </ReviewBar>
        </ReviewSheet>
      )}
    </div>
  );
}
