import { useEffect, useState } from "react";
import type { WatchReview } from "@ext/watch.ts";
import { Button } from "@/components/ui/button";
import { useStored } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";
type View = { watchReview?: WatchReview; watchApproved?: string };
export function WatchApproval() {
  const { t } = useI18n();
  const keys: (keyof View)[] = ["watchReview", "watchApproved"];
  const view = useStored(() => chrome.storage.session.get<View>(keys), keys, "session");
  const watch = view?.watchReview;
  const [expired, setExpired] = useState("");
  useEffect(() => {
    if (!watch) return;
    const timer = setTimeout(
      () => setExpired(watch.id),
      Math.max(0, watch.validUntil - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [watch]);
  if (!watch) return null;
  return (
    <section
      className="space-y-3 rounded-xl border bg-card p-4 text-sm break-all"
      id="watch-review"
    >
      <h2 className="font-semibold">
        {t("watchAccess")} · <bdi>{watch.session}</bdi>
      </h2>
      {expired === watch.id ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <>
          <p className="font-mono" dir="ltr">
            {watch.url}
          </p>
          <p>
            {t("watchEvery", {
              minutes: watch.intervalMinutes,
              date: new Date(watch.expires).toLocaleString(),
            })}
          </p>
          <p>{t("watchSelectors", { selector: watch.selector, ready: watch.ready })}</p>
          <blockquote className="max-h-52 overflow-y-auto whitespace-pre-wrap border-s-2 ps-3">
            <bdi>{watch.text}</bdi>
          </blockquote>
          <p>{t("watchSave", { count: watch.retention })}</p>
          <p>{t("reviewUntil", { time: new Date(watch.validUntil).toLocaleTimeString() })}</p>
          {view?.watchApproved === watch.id ? (
            <p role="status">{t("workspaceReady")}</p>
          ) : (
            <Button
              id="approve-watch"
              onClick={(event) => {
                if (event.isTrusted && watch.validUntil > Date.now())
                  void chrome.storage.session.set({ watchApproved: watch.id });
              }}
            >
              {t("watchApprove")}
            </Button>
          )}
        </>
      )}
      <Button
        variant="outline"
        onClick={() => void chrome.storage.session.remove(["watchReview", "watchApproved"])}
      >
        {t("workspaceCancel")}
      </Button>
    </section>
  );
}
