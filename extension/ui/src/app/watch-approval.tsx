import { useEffect, useState } from "react";
import type { WatchReview } from "@ext/watch.ts";
import { CalendarClock } from "lucide-react";
import { ReviewBar, ReviewSheet } from "@/components/review-sheet";
import { Button } from "@/components/ui/button";
import { useStored } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";
type View = { watchReview?: WatchReview; watchApproved?: string };
export function WatchApproval() {
  const { t, language } = useI18n();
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
    <ReviewSheet
      id="watch-review"
      icon={CalendarClock}
      title={t("watchAccess")}
      subtitle={t("tabControlled", { session: watch.session })}
    >
      {expired === watch.id ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <>
          <div className="space-y-3">
            <p className="select-all break-words font-mono text-sm font-medium" dir="ltr">
              {watch.url}
            </p>
            <div>
              <p className="mb-1 text-xs text-muted-foreground">{t("watchPreview")}</p>
              <blockquote className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words border-s-2 border-primary py-1 ps-3 text-sm font-medium">
                <bdi>{watch.text}</bdi>
              </blockquote>
            </div>
            <dl className="divide-y text-sm">
              <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
                <dt className="text-muted-foreground">{t("watchFrequency")}</dt>
                <dd className="font-medium">
                  {t("watchInterval", { minutes: watch.intervalMinutes })}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
                <dt className="text-muted-foreground">{t("watchExpiry")}</dt>
                <dd className="font-medium">
                  {new Date(watch.expires).toLocaleString(language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </dd>
              </div>
            </dl>
            <p className="text-sm">{t("watchVisitSettings")}</p>
            <p className="text-xs text-muted-foreground">
              {t("watchSave", { count: watch.retention })}
            </p>
            <dl className="divide-y text-xs">
              <div className="grid gap-1 py-2 sm:grid-cols-[8rem_1fr]">
                <dt className="text-muted-foreground">{t("watchTarget")}</dt>
                <dd className="break-words font-mono" dir="ltr">
                  {watch.selector}
                </dd>
              </div>
              <div className="grid gap-1 py-2 sm:grid-cols-[8rem_1fr]">
                <dt className="text-muted-foreground">{t("watchReadyMarker")}</dt>
                <dd className="break-words font-mono" dir="ltr">
                  {watch.ready}
                </dd>
              </div>
            </dl>
          </div>
          {view?.watchApproved === watch.id && (
            <p role="status" className="text-sm font-medium">
              {t("workspaceReady")}
            </p>
          )}
        </>
      )}
      <ReviewBar expires={expired === watch.id ? undefined : watch.validUntil}>
        <Button
          variant="outline"
          onClick={() => void chrome.storage.session.remove(["watchReview", "watchApproved"])}
        >
          {t("workspaceCancel")}
        </Button>
        {expired !== watch.id && view?.watchApproved !== watch.id && (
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
      </ReviewBar>
    </ReviewSheet>
  );
}
