import { useState, useEffect } from "react";
import type { WorkspaceReview, WorkspaceReviewIntent } from "@ext/workspace.ts";
import { Copy, FolderOpen, Save, Trash2 } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { ReviewBar, ReviewResult, ReviewSheet, reviewSpring } from "@/components/review-sheet";
import { ReviewChoice } from "@/components/review-choice";
import { SiteIcon } from "@/components/site-icon";
import { cn } from "@/lib/utils";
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
  const [related, setRelated] = useState("");
  const reduce = useReducedMotion();
  const Action = kind === "delete" ? Trash2 : kind === "restore" ? FolderOpen : Save;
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
          <ol className="max-h-72 space-y-1 overflow-y-auto">
            {snapshot.pages.map((page, i) => {
              const url = new URL(page.url);
              const ordinal = continuation?.ordinals[i] ?? i;
              return (
                <li
                  key={ordinal}
                  className={cn(
                    "transition-colors duration-150",
                    related === page.url && "bg-(--omw-primary-tint)",
                  )}
                >
                  <label
                    className="flex items-start gap-3 p-3 text-sm font-medium"
                    onPointerEnter={(event) => {
                      if (event.pointerType === "mouse") setRelated(page.url);
                    }}
                    onPointerLeave={() => setRelated("")}
                    onFocus={() => setRelated(page.url)}
                    onBlur={() => setRelated("")}
                  >
                    {kind !== "delete" && (
                      <ReviewChoice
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
                    <SiteIcon className="mt-0.5" url={page.url} />
                    <span className="min-w-0 flex-1 space-y-1">
                      <bdi>{page.title}</bdi>
                      {review.repeated.includes(ordinal) && (
                        <span
                          className="flex items-center gap-1 text-xs font-semibold text-foreground sm:ms-2 sm:inline-flex sm:align-middle"
                          data-workspace-repeat={ordinal}
                        >
                          <Copy aria-hidden className="size-4" />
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
                            <wbr />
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
        </>
      )}
      <ReviewBar
        expires={expired || failed ? undefined : expires}
        result={
          !expired && !failed && approved && <ReviewResult>{t("workspaceReady")}</ReviewResult>
        }
      >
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
            <Action aria-hidden className="size-4" />
            {t(button)}
            {kind !== "delete" && (
              <motion.span
                className="min-w-[2ch] border-s border-current/40 ps-2 tabular-nums"
                key={indices.length}
                initial={{ opacity: 0, y: reduce ? 0 : 3 }}
                animate={{ opacity: 1, y: 0 }}
                transition={reviewSpring}
              >
                {indices.length}
              </motion.span>
            )}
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
