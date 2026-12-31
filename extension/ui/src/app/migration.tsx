import { useEffect, useState } from "react";
import type { MigrationView } from "@ext/migration.ts";
import { ArrowRight, Folder, GitCompareArrows } from "lucide-react";
import { ReviewBar, ReviewResult, ReviewSheet } from "@/components/review-sheet";
import { ReviewChoice } from "@/components/review-choice";
import { Button } from "@/components/ui/button";
import { useStored } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";
const keys: (keyof MigrationView)[] = ["migrationReview", "migrationApproved"];
export function MigrationPanel() {
  const { t } = useI18n();
  const view = useStored(() => chrome.storage.session.get<MigrationView>(keys), keys, "session");
  const review = view?.migrationReview;
  const [expired, setExpired] = useState("");
  const [consent, setConsent] = useState("");
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(() => setExpired(review.id), Math.max(0, review.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [review]);
  if (!review) return null;
  const approved =
    view?.migrationApproved?.id === review.id &&
    view.migrationApproved.useMatches === review.useMatches;
  const pending = expired !== review.id && !approved;
  const permitted = !review.useMatches || consent === review.id;
  return (
    <ReviewSheet id="migration-review" title={t("compareAccess")}>
      <dl className="grid items-center gap-3 @sm:grid-cols-[1fr_auto_1fr]">
        <div className="min-w-0 space-y-1">
          <dt className="type-caption text-muted-foreground">{t("compareSource")}</dt>
          <dd className="font-medium" dir="ltr">
            <bdi>{review.source}</bdi>
          </dd>
        </div>
        <div aria-hidden className="flex items-center gap-2 text-muted-foreground">
          <ArrowRight className="size-4 rotate-90 @sm:rotate-0" />
        </div>
        <div className="min-w-0 space-y-1 @sm:text-end">
          <dt className="type-caption text-muted-foreground">{t("compareDestination")}</dt>
          <dd className="font-medium" dir="ltr">
            <bdi>{review.destination}</bdi>
          </dd>
        </div>
        <div className="col-span-full flex flex-wrap items-start gap-x-5 gap-y-2 border border-border bg-(--omw-rail) px-3 py-3">
          <dt className="flex items-center gap-2 text-muted-foreground">
            <Folder aria-hidden className="size-4" />
            {t(review.side === "source" ? "compareFrom" : "compareTo")}
          </dt>
          <dd className="break-all" dir="ltr">
            <bdi>{review.folder}</bdi>
          </dd>
        </div>
      </dl>
      {expired === review.id ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <p className="text-xs text-muted-foreground">{t("compareScope")}</p>
      )}
      {pending && review.useMatches && (
        <label className="flex items-start gap-2">
          <ReviewChoice
            id="compare-sync"
            className="mt-1"
            checked={consent === review.id}
            onChange={(event) => {
              if (event.isTrusted) setConsent(event.target.checked ? review.id : "");
            }}
          />
          {t("compareSync")}
        </label>
      )}
      <ReviewBar
        expires={expired === review.id ? undefined : review.expires}
        result={
          expired !== review.id &&
          approved && <ReviewResult id="comparison-ready">{t("compareReady")}</ReviewResult>
        }
      >
        <Button
          id="stop-comparison"
          variant="outline"
          onClick={() => void chrome.storage.session.remove(keys)}
        >
          {t(approved ? "compareStop" : "workspaceCancel")}
        </Button>
        {pending && (
          <Button
            id="approve-comparison"
            disabled={!permitted}
            onClick={(event) => {
              if (event.isTrusted && permitted && review.expires > Date.now())
                void chrome.storage.session.set({
                  migrationApproved: { id: review.id, useMatches: consent === review.id },
                });
            }}
          >
            <GitCompareArrows aria-hidden className="size-4" />
            {t("compareApprove")}
          </Button>
        )}
      </ReviewBar>
    </ReviewSheet>
  );
}
