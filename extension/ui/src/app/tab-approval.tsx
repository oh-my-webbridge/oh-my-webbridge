import { useEffect, useState } from "react";
import type { TabReview } from "@ext/task-tabs.ts";
import { Button } from "@/components/ui/button";
import { useStored } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";

type View = { tabReview?: TabReview; approvedTabs?: string };
export function TabApproval() {
  const { t } = useI18n();
  const keys: (keyof View)[] = ["tabReview", "approvedTabs"];
  const view = useStored(() => chrome.storage.session.get<View>(keys), keys, "session");
  const review = view?.tabReview;
  const [expired, setExpired] = useState("");
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(() => setExpired(review.id), Math.max(0, review.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [review]);
  if (!review) return null;
  const eligible = review.entries.filter((e) => !e.reason);
  return (
    <section id="task-tab-review" className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <h2 className="font-semibold">
        {t("taskReview", { session: review.session, count: eligible.length })}
      </h2>
      {expired === review.id ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <>
          {eligible.map((e) => (
            <div className="break-all border-t pt-2" key={e.tabId}>
              <span>
                #{e.tabId} · <bdi>{e.title}</bdi>
              </span>
              <p className="font-mono text-xs" dir="ltr">
                {e.origin}
              </p>
            </div>
          ))}
          <p>{t("reviewUntil", { time: new Date(review.expires).toLocaleTimeString() })}</p>
          {view?.approvedTabs === review.id ? (
            <p role="status">{t("workspaceReady")}</p>
          ) : (
            <Button
              id="approve-tabs"
              onClick={(event) => {
                if (event.isTrusted && review.expires > Date.now())
                  void chrome.storage.session.set({ approvedTabs: review.id });
              }}
            >
              {t(review.muted ? "taskMute" : "taskUnmute")}
            </Button>
          )}
        </>
      )}
      <Button
        variant="outline"
        onClick={() => void chrome.storage.session.remove(["tabReview", "approvedTabs"])}
      >
        {t("workspaceCancel")}
      </Button>
    </section>
  );
}
