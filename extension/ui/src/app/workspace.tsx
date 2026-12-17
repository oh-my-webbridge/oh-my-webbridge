import { useState, useEffect } from "react";
import type { WorkspaceReview } from "@ext/workspace.ts";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useStored } from "@/lib/extension";

type View = {
  workspaceReview?: WorkspaceReview;
  workspaceSelection?: { id: string; indices: number[] };
};

function Review({ review, approved }: { review: WorkspaceReview; approved?: number[] }) {
  const { t } = useI18n();
  const { snapshot, kind, session, id, expires, continuation } = review;
  const [checkedTabs, setCheckedTabs] = useState(!continuation);
  const [indices, setIndices] = useState(() => snapshot.pages.map((_, i) => i));
  const [expired, setExpired] = useState(() => expires <= Date.now());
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
      <h2 className="break-all font-semibold">
        <bdi>{snapshot.name}</bdi> · {t("workspaceVersion", { count: snapshot.revision })}
      </h2>
      <p className="break-all">{t("workspaceTask", { session, group: snapshot.group })}</p>
      {kind === "restore" && <p>{t("workspaceContact")}</p>}
      {expired ? (
        <p role="alert">{t("workspaceExpired")}</p>
      ) : (
        <>
          <ol className="max-h-72 space-y-2 overflow-y-auto">
            {snapshot.pages.map((page, i) => {
              const url = new URL(page.url);
              const ordinal = continuation?.ordinals[i] ?? i;
              return (
                <li key={i} className="border-t pt-2">
                  <label className="block break-all">
                    {kind !== "delete" && (
                      <input
                        type="checkbox"
                        disabled={!!approved}
                        checked={(approved ?? indices).includes(i)}
                        onChange={(e) =>
                          setIndices(
                            e.target.checked ? [...indices, i] : indices.filter((j) => j !== i),
                          )
                        }
                      />
                    )}{" "}
                    {ordinal + 1}. <bdi>{page.title}</bdi>
                    <strong className="block" dir="ltr">
                      {url.origin}
                    </strong>
                    <span className="block font-mono text-xs" dir="ltr">
                      {page.url}
                    </span>
                    {/[?#]/u.test(page.url) && (
                      <span className="block">{t("workspacePrivate")}</span>
                    )}
                    {review.repeated.includes(ordinal) && (
                      <span className="block" data-workspace-repeat={ordinal}>
                        {t("workspaceRepeat")}
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
          </ol>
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
          <p>{t("reviewUntil", { time: new Date(expires).toLocaleTimeString() })}</p>
          {approved ? (
            <p role="status">{t("workspaceReady")}</p>
          ) : (
            <Button
              id="approve-workspace"
              disabled={!indices.length || !checkedTabs}
              onClick={(e) => {
                if (e.isTrusted && checkedTabs && expires > Date.now())
                  void chrome.storage.session.set({ workspaceSelection: { id, indices } });
              }}
            >
              {t(button)}
            </Button>
          )}
        </>
      )}
      <Button
        variant="outline"
        id="cancel-workspace"
        onClick={() =>
          void chrome.storage.session.remove(["workspaceReview", "workspaceSelection"])
        }
      >
        {t("workspaceCancel")}
      </Button>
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
    <section className="space-y-2 rounded-xl border bg-card p-4 text-sm">
      {review && (
        <Review
          key={review.id}
          review={review}
          approved={
            view?.workspaceSelection?.id === review.id ? view.workspaceSelection.indices : undefined
          }
        />
      )}
      {!!size && (
        <p className="text-xs text-muted-foreground">{t("workspaceSize", { count: size })}</p>
      )}
    </section>
  );
}
