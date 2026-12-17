import { useEffect, useState } from "react";
import type { FileReviewState } from "@ext/local-bookmarks.ts";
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
  const { t } = useI18n();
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
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 text-sm break-all">
      {backup && (
        <details>
          <summary>
            {t("fileBackup")} · {new Date(backup.at).toLocaleString()}
          </summary>
          <p className="select-all font-mono" dir="ltr">
            {backup.before.url}
          </p>
          <p className="select-all font-mono" dir="ltr">
            {backup.after}
          </p>
          <Button variant="outline" onClick={() => void chrome.storage.local.remove("fileBackup")}>
            {t("fileClear")}
          </Button>
        </details>
      )}
      {review && (
        <div key={review.id} id="file-review" className="space-y-3">
          <h2 className="font-semibold">
            <bdi>{review.folder}</bdi> · <bdi>{review.session}</bdi>
          </h2>
          {expired === review.id ? (
            <p role="alert">{t("workspaceExpired")}</p>
          ) : (
            <>
              <p>{t("reviewUntil", { time: new Date(review.expires).toLocaleTimeString() })}</p>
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
                  <p>{t("fileNotice")}</p>
                  <label>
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
                  <label>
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
                  <p dir="ltr">{view.fileGrant.source}</p>
                  <p dir="ltr">{view.fileGrant.search}</p>
                  {!review.report && (
                    <p id="file-ready" role="status">
                      {t("workspaceReady")}
                    </p>
                  )}
                </>
              )}
              {review.report?.partial && <p role="alert">{t("filePartial")}</p>}
              <div className="max-h-72 space-y-2 overflow-y-auto">
                {review.links.map((link) => {
                  const row = review.report?.items.find(
                    (item) => item.bookmarkId === link.bookmarkId,
                  );
                  const options = row?.candidates ?? [];
                  const selected = options.find((o) => o.candidateId === view.fileSelected);
                  return (
                    <div className="space-y-2 border-t pt-2" key={link.bookmarkId}>
                      <p dir="ltr" className="select-all font-mono">
                        {link.url}
                      </p>
                      {row && <p>{options.length ? t("fileChoices") : t("fileNone")}</p>}
                      {options.map((c) => (
                        <div
                          key={c.candidateId}
                          className={selected === c ? "border-s-2 ps-2 font-semibold" : ""}
                        >
                          <label className="flex items-start gap-2">
                            <input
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
                            <span dir="ltr" className="select-all font-mono">
                              {c.url}
                            </span>
                          </label>
                          <p>
                            {c.size} B · {new Date(c.modified).toLocaleString()}
                          </p>
                          {selected === c && review.choice !== c.candidateId && (
                            <p id="file-chosen" role="status">
                              {t("fileSelected")}
                            </p>
                          )}
                          {selected === c && review.choice === c.candidateId && (
                            <>
                              <p>{t("fileWarning")}</p>
                              {view.fileApproved === c.candidateId ? (
                                <p id="file-approved" role="status">
                                  {t("workspaceReady")}
                                </p>
                              ) : (
                                <Button
                                  id="file-approve"
                                  onClick={(event) => {
                                    if (event.isTrusted && Date.now() < review.expires)
                                      void chrome.storage.session.set({
                                        fileApproved: c.candidateId,
                                      });
                                  }}
                                >
                                  {t("fileApprove")}
                                </Button>
                              )}
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </>
          )}
          <Button
            id="file-cancel"
            variant="outline"
            onClick={() => void chrome.storage.session.remove(keys)}
          >
            {t("workspaceCancel")}
          </Button>
        </div>
      )}
    </section>
  );
}
