import { useState, useEffect } from "react";
import type { WorkspaceReview, WorkspaceReviewIntent } from "@ext/workspace.ts";
import { FolderOpen } from "lucide-react";
import { ReviewBar, ReviewSheet } from "@/components/review-sheet";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useStored } from "@/lib/extension";

type View = {
  workspaceReview?: WorkspaceReview;
  workspaceSelection?: { id: string; indices: number[] };
};

function Review({ review, approved }: { review: WorkspaceReview; approved?: number[] }) {
  const { t } = useI18n();
  const { snapshot, kind, id, expires, continuation } = review;
  const [checkedTabs, setCheckedTabs] = useState(!continuation);
  const [indices, setIndices] = useState(() => snapshot.pages.map((_, i) => i));
  const [expired, setExpired] = useState(() => expires <= Date.now());
  const [failed, setFailed] = useState(false);
  async function respond(intent: WorkspaceReviewIntent) {
    const result = await chrome.runtime.sendMessage<
      WorkspaceReviewIntent,
      boolean | { error: string }
    >(intent);
    setFailed(result !== true);
  }
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires]);
  const button =
    kind === "delete"
      ? "workspaceDelete"
      : kind === "restore"
        ? "workspaceOpen"
        : snapshot.revision > 1
          ? "workspaceReplace"
          : "workspaceSave";
  return (
    <div className="space-y-3" id="workspace-review">
      {expired || failed ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <>
          <ol className="max-h-72 divide-y overflow-y-auto">
            {snapshot.pages.map((page, i) => {
              const url = new URL(page.url);
              const ordinal = continuation?.ordinals[i] ?? i;
              return (
                <li key={i}>
                  <label className="flex items-start gap-3 py-3 text-sm font-medium">
                    {kind !== "delete" && (
                      <input
                        className="mt-0.5 shrink-0"
                        type="checkbox"
                        disabled={!!approved}
                        checked={(approved ?? indices).includes(i)}
                        onChange={(e) =>
                          setIndices(
                            e.target.checked ? [...indices, i] : indices.filter((j) => j !== i),
                          )
                        }
                      />
                    )}
                    <span className="min-w-4 text-muted-foreground tabular-nums">
                      {ordinal + 1}
                    </span>
                    <span className="min-w-0 flex-1 space-y-1">
                      <bdi>{page.title}</bdi>
                      {review.repeated.includes(ordinal) && (
                        <span
                          className="ms-2 text-xs font-medium text-foreground"
                          data-workspace-repeat={ordinal}
                        >
                          {t("workspaceRepeat")}
                        </span>
                      )}
                      <span
                        className="block select-all font-mono text-xs font-normal text-muted-foreground"
                        dir="ltr"
                      >
                        {page.url.startsWith(url.origin) ? (
                          <>
                            <strong className="font-medium text-foreground">{url.origin}</strong>
                            {page.url.slice(url.origin.length)}
                          </>
                        ) : (
                          page.url
                        )}
                      </span>
                      {/[?#]/u.test(page.url) && (
                        <span className="block text-xs text-destructive">
                          {t("workspacePrivate")}
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ol>
          {kind === "restore" && (
            <p className="text-xs leading-relaxed text-muted-foreground">{t("workspaceContact")}</p>
          )}
          {continuation && (
            <div className="space-y-1">
              {continuation.uncertain !== undefined && (
                <p>{t("workspaceUnknown", { page: continuation.uncertain + 1 })}</p>
              )}
              <label>
                <input
                  id="workspace-checked-tabs"
                  type="checkbox"
                  disabled={!!approved}
                  checked={!!approved || checkedTabs}
                  onChange={(e) => setCheckedTabs(e.target.checked)}
                />{" "}
                {t("workspaceChecked")}
              </label>
            </div>
          )}
          {approved ? <p role="status">{t("workspaceReady")}</p> : null}
        </>
      )}
      <ReviewBar expires={expired || failed ? undefined : expires}>
        <Button
          variant="outline"
          id="cancel-workspace"
          onClick={(event) => {
            if (event.isTrusted) void respond({ workspaceReviewAction: "cancel", id });
          }}
        >
          {t("workspaceCancel")}
        </Button>
        {!expired && !approved && !failed && (
          <Button
            id="approve-workspace"
            disabled={!indices.length || !checkedTabs}
            onClick={(e) => {
              if (e.isTrusted && checkedTabs && expires > Date.now())
                void respond({
                  workspaceReviewAction: "approve",
                  id,
                  indices,
                });
            }}
          >
            {t(button)}
          </Button>
        )}
      </ReviewBar>
    </div>
  );
}

export function WorkspacePanel() {
  const { t } = useI18n();
  const keys: (keyof View)[] = ["workspaceReview", "workspaceSelection"];
  const view = useStored(() => chrome.storage.session.get<View>(keys), keys, "session");
  const size = useStored(
    async () => {
      const { workspaces } = await chrome.storage.local.get<{
        workspaces?: WorkspaceReview["snapshot"][];
      }>("workspaces");
      return workspaces?.length
        ? new TextEncoder().encode(JSON.stringify(workspaces)).byteLength
        : 0;
    },
    ["workspaces"],
    "local",
  );
  const review = view?.workspaceReview;
  if (!review && !size) return null;
  return (
    <ReviewSheet
      icon={FolderOpen}
      title={review ? review.snapshot.name : t("workspaceSize", { count: size ?? 0 })}
      subtitle={
        review && (
          <>
            {t("workspaceTask", { session: review.session, group: review.snapshot.group })} ·{" "}
            {t("workspaceVersion", { count: review.snapshot.revision })}
          </>
        )
      }
    >
      {review && (
        <Review
          key={review.id}
          review={review}
          approved={
            view?.workspaceSelection?.id === review.id ? view.workspaceSelection.indices : undefined
          }
        />
      )}
    </ReviewSheet>
  );
}
