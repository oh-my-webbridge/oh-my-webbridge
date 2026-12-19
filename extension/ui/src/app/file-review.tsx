import { useEffect, useState } from "react";
import type { FileReviewState } from "@ext/local-bookmarks.ts";
import { FileSearch, History } from "lucide-react";
import { ReviewBar, ReviewSheet } from "@/components/review-sheet";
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
          icon={History}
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
          icon={FileSearch}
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
                    {t("fileGrant")}
                  </Button>
                </form>
              ) : (
                <>
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 border-b pb-4">
                    <dt className="text-muted-foreground">{t("fileSource")}</dt>
                    <dd dir="ltr" className="select-all font-mono text-xs">
                      {view.fileGrant.source}
                    </dd>
                    <dt className="text-muted-foreground">{t("fileSearch")}</dt>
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
                      <p dir="ltr" className="select-all break-all font-mono text-sm font-medium">
                        {link.url}
                      </p>
                      {row && (
                        <p className="pt-1 text-xs text-muted-foreground">
                          {options.length ? t("fileChoices") : t("fileNone")}
                        </p>
                      )}
                      {options.map((c) => (
                        <div
                          key={c.candidateId}
                          className={selected === c ? "rounded-lg bg-accent" : ""}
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
                              {c.url}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {c.size.toLocaleString(language)} B ·{" "}
                              {new Date(c.modified).toLocaleString(language)}
                            </span>
                          </label>
                          {selected === c && review.choice !== c.candidateId && (
                            <p id="file-chosen" role="status">
                              {t("fileSelected")}
                            </p>
                          )}
                          {selected === c && preview && view.fileApproved === c.candidateId && (
                            <p id="file-approved" className="px-3 pb-2 text-xs" role="status">
                              {t("workspaceReady")}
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
          <ReviewBar expires={expired === review.id ? undefined : review.expires}>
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
                {t("fileApprove")}
              </Button>
            )}
          </ReviewBar>
        </ReviewSheet>
      )}
    </div>
  );
}
