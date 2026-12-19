import { useEffect, useState } from "react";
import type { MigrationView } from "@ext/migration.ts";
import { ArrowLeftRight } from "lucide-react";
import { ReviewBar, ReviewSheet } from "@/components/review-sheet";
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
    <ReviewSheet id="migration-review" icon={ArrowLeftRight} title={t("compareAccess")}>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">{t("compareSource")}</dt>
        <dd className="break-all" dir="ltr">
          <bdi>{review.source}</bdi>
        </dd>
        <dt className="text-muted-foreground">{t("compareDestination")}</dt>
        <dd className="break-all" dir="ltr">
          <bdi>{review.destination}</bdi>
        </dd>
        <dt className="text-muted-foreground">
          {t(review.side === "source" ? "compareFrom" : "compareTo")}
        </dt>
        <dd className="break-all" dir="ltr">
          <bdi>{review.folder}</bdi>
        </dd>
      </dl>
      {expired === review.id ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t("compareScope")}</p>
          {approved && (
            <p id="comparison-ready" role="status">
              {t("compareReady")}
            </p>
          )}
        </>
      )}
      {pending && review.useMatches && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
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
      <ReviewBar expires={expired === review.id ? undefined : review.expires}>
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
            {t("compareApprove")}
          </Button>
        )}
      </ReviewBar>
    </ReviewSheet>
  );
}
