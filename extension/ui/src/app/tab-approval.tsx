import { useEffect, useState } from "react";
import type { TabReview } from "@ext/task-tabs.ts";
import { Volume2, VolumeX, Pin } from "lucide-react";
import { ReviewBar, ReviewResult, ReviewSheet } from "@/components/review-sheet";
import { SiteIcon } from "@/components/site-icon";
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
  const skipped = review.entries.filter((e) => e.reason);
  const Action = review.muted ? VolumeX : Volume2;
  return (
    <ReviewSheet
      id="task-tab-review"
      title={t("taskReview", { session: review.session, count: eligible.length })}
    >
      {expired === review.id ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <>
          <div className="max-h-56 divide-y overflow-y-auto">
            {eligible.map((e) => (
              <div className="flex items-start gap-2.5 py-3" key={e.tabId}>
                <SiteIcon className="mt-0.5" url={e.origin} />
                <div className="min-w-0 flex-1 space-y-1">
                  <bdi className="font-medium">{e.title}</bdi>
                  <p className="text-xs text-muted-foreground" dir="ltr">
                    {e.origin} <span className="ms-2 tabular-nums">#{e.tabId}</span>
                  </p>
                </div>
              </div>
            ))}
          </div>
          {skipped.length > 0 && (
            <div className="space-y-2 border-t py-3">
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                {t("taskSkipped", { count: skipped.length })}
              </p>
              {skipped.map((e) => (
                <div key={e.tabId} className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-start gap-2.5">
                    <SiteIcon className="mt-0.5" url={e.origin} />
                    <div className="space-y-1">
                      {e.title && <bdi className="font-medium">{e.title}</bdi>}
                      <p className="text-xs text-muted-foreground" dir="ltr">
                        {e.origin} <span className="ms-2 tabular-nums">#{e.tabId}</span>
                      </p>
                    </div>
                  </div>
                  {e.reason === "pinned" && (
                    <span className="type-caption flex items-center gap-1 text-muted-foreground">
                      <Pin aria-hidden className="size-4" />
                      {t("tabPinned")}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <ReviewBar
        expires={expired === review.id ? undefined : review.expires}
        result={
          expired !== review.id &&
          view?.approvedTabs === review.id && <ReviewResult>{t("workspaceReady")}</ReviewResult>
        }
      >
        <Button
          variant="outline"
          onClick={() => void chrome.storage.session.remove(["tabReview", "approvedTabs"])}
        >
          {t("workspaceCancel")}
        </Button>
        {expired !== review.id && view?.approvedTabs !== review.id && (
          <Button
            id="approve-tabs"
            onClick={(event) => {
              if (event.isTrusted && review.expires > Date.now())
                void chrome.storage.session.set({ approvedTabs: review.id });
            }}
          >
            <Action aria-hidden className="size-4" />
            {t(review.muted ? "taskMute" : "taskUnmute")}
          </Button>
        )}
      </ReviewBar>
    </ReviewSheet>
  );
}
