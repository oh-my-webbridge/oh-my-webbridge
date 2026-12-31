import { access, labels, setAccess, type Grant } from "@ext/access.ts";
import { peerMessage, type ConnectionState } from "@ext/status.ts";
import {
  ActivityIcon,
  BookOpenIcon,
  ChevronDownIcon,
  PauseIcon,
  PlayIcon,
  Settings2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import type * as React from "react";
import { BrandMark } from "@/components/brand-mark";
import { PromptComposer } from "@/components/prompt-composer";
import { ReleaseNotice } from "@/components/release-notice";
import { SiteIcon } from "@/components/site-icon";
import { ConnectionLabel, StatusLabel } from "@/components/status-label";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Switch } from "@/components/ui/switch";
import {
  openPage,
  useActiveTab,
  useConnection,
  useControls,
  usePendingQueues,
  useReleaseCheck,
} from "@/lib/extension";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const docs = "https://oh-my-webbridge.github.io";

const setupHints = {
  unpaired: "popupHint_unpaired",
  offline: "popupHint_offline",
  rejected: "popupHint_rejected",
} as const satisfies Partial<Record<ConnectionState, string>>;

const needsSetup = (state: ConnectionState): state is keyof typeof setupHints =>
  state in setupHints;

const quickGrants: Grant[] = ["tabs", "editBookmarks", "history"];

function QuickGrantRow({ grant }: { grant: Grant }): React.ReactElement {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let epoch = 0;
    const load = () => {
      const v = ++epoch;
      void access(grant).then((val) => {
        if (v === epoch) setEnabled(val === "available");
      });
    };
    load();
    chrome.permissions.onAdded.addListener(load);
    chrome.permissions.onRemoved.addListener(load);
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && "access." + grant in changes) load();
    };
    chrome.storage.onChanged.addListener(changed);
    return () => {
      epoch++;
      chrome.permissions.onAdded.removeListener(load);
      chrome.permissions.onRemoved.removeListener(load);
      chrome.storage.onChanged.removeListener(changed);
    };
  }, [grant]);

  const id = `pop-access-${grant}`;
  return (
    <div className="omw-row-hover flex items-center justify-between gap-2 px-3 py-1.5 text-xs">
      <label className="cursor-pointer font-medium" htmlFor={id}>
        {t(labels[grant])}
      </label>
      <Switch
        checked={enabled === true}
        disabled={saving || enabled === undefined}
        id={id}
        onCheckedChange={(value) => {
          setSaving(true);
          void setAccess(grant, value).finally(() => setSaving(false));
        }}
      />
    </div>
  );
}

export function Popup(): React.ReactElement {
  const { t } = useI18n();
  const connection = useConnection();
  const controls = useControls();
  const pending = usePendingQueues();
  const tab = useActiveTab();
  const releaseCheck = useReleaseCheck();
  const [promptOpen, setPromptOpen] = useState(false);

  if (!connection) return <div className="h-24 w-[360px]" />;
  const { state, versions } = connection;
  const incompatible = versions?.compatibility === "incompatible-protocol";
  const tabControl = tab?.id && controls ? controls[tab.id] : undefined;
  const controlledEntries = Object.entries(controls ?? {});
  const isLive = Boolean(tabControl) || controlledEntries.length > 0;

  return (
    <main className="omw-spec-top flex max-h-[540px] w-[360px] flex-col bg-background text-foreground">
      <header
        className={cn(
          "omw-chrome-glass sticky top-0 z-10 flex h-9.5 shrink-0 items-center gap-2 border-b border-border px-3",
          isLive && "border-t-2 border-t-live",
        )}
      >
        <BrandMark className="size-4.5 rounded-[2px]" />
        <h1 className="font-semibold text-[13px] leading-5">{t("extensionName")}</h1>
        <ConnectionLabel className="ms-auto" state={state} />
      </header>

      {versions?.compatibility === "compatible-skew" && (
        <div
          className="flex gap-2 border-b border-border bg-live/8 px-3 py-2 text-xs"
          role="status"
        >
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-live-ink" />
          <p>
            {t("peerSkewPopup", {
              extension: versions.extension,
              daemon: versions.daemon ?? "?",
            })}
          </p>
        </div>
      )}

      {needsSetup(state) ? (
        <div className="divide-y divide-border">
          <div className="space-y-2.5 p-3">
            <p className="text-muted-foreground text-xs leading-5">
              {t(incompatible ? peerMessage(versions) : setupHints[state])}
            </p>
            <ReleaseNotice check={releaseCheck} daemon={versions?.daemon} />
          </div>
          <div className="bg-(--omw-rail) p-3">
            <Button className="w-full" onClick={() => openPage("app.html")} size="sm">
              {t("openSetup")}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 divide-y divide-border overflow-y-auto">
            {pending.length > 0 && (
              <div className="flex items-center justify-between gap-2 border-s-2 border-s-live bg-live/8 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <div className="font-medium text-foreground">
                    {t("pendingBannerTitle", { count: pending.length })}
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {t(pending[0]!.title)}
                  </div>
                </div>
                <Button onClick={() => openPage("app.html#approvals")} size="xs">
                  {t("viewApprovals")}
                </Button>
              </div>
            )}

            <ReleaseNotice check={releaseCheck} daemon={versions?.daemon} />

            {tab && (
              <div className="divide-y divide-border">
                <div className="flex items-center justify-between bg-(--omw-rail) px-3 py-1 font-mono text-[10.5px] tracking-[0.04em] text-muted-foreground">
                  <span>{t("sessionHeading")}</span>
                  <span>{t("stateHeading")}</span>
                </div>
                <div className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <SiteIcon favIconUrl={tab.favIconUrl} url={tab.url} />
                    <div className="min-w-0">
                      <div className="font-medium">{t("thisTab")}</div>
                      {tab.title && (
                        <div className="truncate text-[11px] text-muted-foreground">
                          {tab.title}
                        </div>
                      )}
                    </div>
                  </div>
                  {tabControl ? (
                    <StatusLabel tone="live">
                      {t(tabControl.busy ? "tabWorking" : "tabControlled", {
                        session: tabControl.session,
                      })}
                    </StatusLabel>
                  ) : (
                    <StatusLabel tone="muted">{t("tabNotControlled")}</StatusLabel>
                  )}
                </div>
              </div>
            )}

            <div className="divide-y divide-border">
              <div className="flex items-center justify-between bg-(--omw-rail) px-3 py-1 font-mono text-[10.5px] tracking-[0.04em] text-muted-foreground">
                <span>{t("quickGrantsHeading")}</span>
                <span>{t("grantReadWrite")}</span>
              </div>
              {quickGrants.map((grant) => (
                <QuickGrantRow grant={grant} key={grant} />
              ))}
            </div>

            {tab && (
              <Collapsible onOpenChange={setPromptOpen} open={promptOpen}>
                <CollapsibleTrigger
                  className="omw-row-hover flex w-full items-center justify-between px-3 py-2 text-start text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-prompt-toggle=""
                >
                  <span>{t("promptDrawerTitle")}</span>
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 text-muted-foreground transition-transform duration-150",
                      promptOpen && "rotate-180",
                    )}
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel className="border-t border-border bg-(--omw-rail) p-3">
                  <PromptComposer tab={tab} />
                </CollapsiblePanel>
              </Collapsible>
            )}
          </div>

          <footer className="flex h-8.5 shrink-0 items-center justify-between gap-2 border-t border-border bg-(--omw-rail) px-2.5">
            <Button
              onClick={() => void chrome.storage.local.set({ paused: state !== "paused" })}
              size="xs"
              variant="ghost"
            >
              {state === "paused" ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
              {t(state === "paused" ? "resume" : "pause")}
            </Button>
            <div className="flex items-center gap-1.5 text-[11px]">
              <button
                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-muted-foreground hover:text-foreground"
                onClick={() => openPage("app.html#doctor")}
                type="button"
              >
                <ActivityIcon aria-hidden className="size-3" />
                {t("diagShort")}
              </button>
              <span className="text-border">|</span>
              <button
                className="inline-flex items-center gap-1 px-1.5 py-0.5 font-medium text-foreground hover:underline"
                onClick={() => openPage("app.html#settings")}
                type="button"
              >
                <Settings2Icon aria-hidden className="size-3" />
                {t("allSettingsLink")}
              </button>
              <Button
                aria-label={t("documentation")}
                render={<a href={docs} rel="noreferrer" target="_blank" />}
                size="icon-xs"
                variant="ghost"
              >
                <BookOpenIcon aria-hidden />
              </Button>
            </div>
          </footer>
        </>
      )}
    </main>
  );
}
