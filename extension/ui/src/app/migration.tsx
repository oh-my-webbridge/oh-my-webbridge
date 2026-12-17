import { useEffect, useState } from "react";
import type { MigrationReview } from "@ext/migration.ts";
import { Button } from "@/components/ui/button";
import { useStored } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";
type State = { migrationReview?: MigrationReview; migrationApproved?: string };
const keys: (keyof State)[] = ["migrationReview", "migrationApproved"];
export function MigrationPanel() {
  const { t } = useI18n();
  const view = useStored(() => chrome.storage.session.get<State>(keys), keys, "session");
  const review = view?.migrationReview;
  const [expired, setExpired] = useState("");
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(() => setExpired(review.id), Math.max(0, review.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [review]);
  if (!review) return null;
  return (
    <section
      id="migration-review"
      className="space-y-3 rounded-xl border bg-card p-4 text-sm break-all"
    >
      <h2 className="font-semibold">{t("compareAccess")}</h2>
      <p>{t("compareProfiles", { source: review.source, destination: review.destination })}</p>
      <p>
        {t(review.side === "source" ? "compareFrom" : "compareTo")} · <bdi>{review.folder}</bdi>
      </p>
      {expired === review.id ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <>
          <p>{t("compareScope")}</p>
          <p>{t("reviewUntil", { time: new Date(review.expires).toLocaleTimeString() })}</p>
          {view?.migrationApproved === review.id ? (
            <p id="comparison-ready" role="status">
              {t("compareReady")}
            </p>
          ) : (
            <Button
              id="approve-comparison"
              onClick={(event) => {
                if (event.isTrusted && review.expires > Date.now())
                  void chrome.storage.session.set({ migrationApproved: review.id });
              }}
            >
              {t("compareApprove")}
            </Button>
          )}
        </>
      )}
      <Button
        id="stop-comparison"
        variant="outline"
        onClick={() => void chrome.storage.session.remove(keys)}
      >
        {t("compareStop")}
      </Button>
    </section>
  );
}
