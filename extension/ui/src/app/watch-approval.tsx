import { useEffect, useState } from "react";
import type { WatchReview } from "@ext/watch.ts";
import { CalendarClock, Repeat2, CalendarDays, ScanText } from "lucide-react";
import { ReviewBar, ReviewResult, ReviewSheet } from "@/components/review-sheet";
import { SiteIcon } from "@/components/site-icon";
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
      title={t("watchAccess")}
      subtitle={t("tabControlled", { session: watch.session })}
    >
      {expired === watch.id ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <>
          <div className="space-y-3">
            <p
              className="flex items-start gap-2 select-all break-words font-mono text-sm font-medium"
              dir="ltr"
            >
              <SiteIcon className="mt-0.5" url={watch.url} />
              <span>{watch.url}</span>
            </p>
            <div className="border border-border bg-(--omw-rail) px-4 py-3">
              <p className="type-caption flex items-center gap-2 text-muted-foreground">
                <ScanText className="size-4" aria-hidden />
                {t("watchPreview")}
              </p>
              <blockquote className="my-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-medium">
                <bdi>{watch.text}</bdi>
              </blockquote>
              <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
                <div className="flex flex-wrap gap-2">
                  <dt className="text-muted-foreground">{t("watchTarget")}</dt>
                  <dd className="font-mono" dir="ltr">
                    {watch.selector}
                  </dd>
                </div>
                <div className="flex flex-wrap gap-2">
                  <dt className="text-muted-foreground">{t("watchReadyMarker")}</dt>
                  <dd className="font-mono" dir="ltr">
                    {watch.ready}
                  </dd>
                </div>
              </dl>
            </div>
            <dl className="grid gap-y-3 py-1 text-sm @sm:grid-cols-[auto_minmax(0,1fr)] @sm:gap-x-6">
              <div className="grid gap-y-1 @sm:col-span-full @sm:grid-cols-subgrid">
                <dt className="flex items-center gap-2 text-muted-foreground">
                  <Repeat2 aria-hidden className="size-4" />
                  {t("watchFrequency")}
                </dt>
                <dd className="font-medium">
                  {t("watchInterval", { minutes: watch.intervalMinutes })}
                </dd>
              </div>
              <div className="grid gap-y-1 @sm:col-span-full @sm:grid-cols-subgrid">
                <dt className="flex items-center gap-2 text-muted-foreground">
                  <CalendarDays aria-hidden className="size-4" />
                  {t("watchExpiry")}
                </dt>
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
          </div>
        </>
      )}
      <ReviewBar
        expires={expired === watch.id ? undefined : watch.validUntil}
        result={
          expired !== watch.id &&
          view?.watchApproved === watch.id && <ReviewResult>{t("workspaceReady")}</ReviewResult>
        }
      >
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
            <CalendarClock aria-hidden className="size-4" />
            {t("watchApprove")}
          </Button>
        )}
      </ReviewBar>
    </ReviewSheet>
  );
}
