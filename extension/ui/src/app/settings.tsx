import { access, labels, setAccess, sources, type Grant } from "@ext/access.ts";
import {
  daemonOrigin,
  peerMessage,
  saveToken as storeToken,
  validToken,
  type ChannelStatus,
} from "@ext/status.ts";
import {
  ChevronRightIcon,
  KeyRoundIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";
import type * as React from "react";
import { Approval, RecoveryList } from "@/app/approval";
import { FileReview } from "@/app/file-review";
import { Inbox } from "@/app/inbox";
import { MigrationPanel } from "@/app/migration";
import { TabApproval } from "@/app/tab-approval";
import { WatchApproval } from "@/app/watch-approval";
import { WorkspacePanel } from "@/app/workspace";
import type { SettingsTab } from "@/components/rail-page";
import { PageTitle } from "@/components/rail-page";
import { ReleaseNotice } from "@/components/release-notice";
import { ConnectionLabel, StatusLabel } from "@/components/status-label";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toastManager } from "@/components/ui/toast";
import {
  isFirefox,
  setPreference,
  useConnection,
  useDaemon,
  usePreferences,
  useReleaseCheck,
  useSkills,
  useToken,
  useUserScripts,
  version,
  type PendingQueueItem,
} from "@/lib/extension";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const READ_GRANTS: Grant[] = [
  ...sources.filter((g) => !isFirefox || g !== "reading_list"),
  "suggestions",
];

const WRITE_GRANTS: Grant[] = [
  "editBookmarks",
  "syncBookmarks",
  "workspaces",
  "taskTabs",
  "pageWatch",
  "localFiles",
  "migration",
  "downloadRecords",
];

const ALL_GRANTS = [...READ_GRANTS, ...WRITE_GRANTS];

function SectionBand({
  title,
  meta,
  action,
  mutedBand = true,
}: {
  title: string;
  meta?: React.ReactNode;
  action?: React.ReactNode;
  mutedBand?: boolean;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border px-5 py-2",
        mutedBand ? "bg-(--omw-rail)" : "bg-background",
      )}
    >
      <h2 className="type-caption text-muted-foreground">{title}</h2>
      <div className="flex max-w-full flex-wrap items-center gap-2.5">
        {meta && (
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{meta}</span>
        )}
        {action}
      </div>
    </div>
  );
}

function HairlineList({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div className={cn("divide-y divide-border border-b border-border bg-surface", className)}>
      {children}
    </div>
  );
}

function Row({
  label,
  description,
  htmlFor,
  className,
  children,
}: {
  label: string;
  description?: string;
  htmlFor?: string;
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "omw-row-hover flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-2.5",
        className,
      )}
    >
      <div className="min-w-[min(100%,8rem)] flex-1">
        <label className="cursor-pointer font-medium text-[13px] leading-4.5" htmlFor={htmlFor}>
          {label}
        </label>
        {description && (
          <p className="mt-0.5 wrap-anywhere text-muted-foreground text-xs leading-4.5">
            {description}
          </p>
        )}
      </div>
      <div className="max-w-full shrink-0">{children}</div>
    </div>
  );
}

const masked = (token: string): string => `${token.slice(0, 4)}…${token.slice(-4)}`;

function ChannelRow({ channel }: { channel: ChannelStatus }): React.ReactElement {
  const { t } = useI18n();
  if (!channel.encrypted) {
    return (
      <Row
        description={
          channel.error ? t("channelFailed", { reason: channel.error }) : t("channelPlain")
        }
        label={t("channelLabel")}
      >
        <span className="font-mono text-xs text-muted-foreground">{t("channelOff")}</span>
      </Row>
    );
  }
  return (
    <Row
      className="max-sm:flex-col max-sm:items-stretch max-sm:gap-2"
      description={t("channelEncrypted")}
      label={t("channelLabel")}
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 wrap-anywhere text-end font-mono text-[11px] tabular-nums max-sm:[&_dt]:text-start">
        <dt className="text-muted-foreground">{t("channelExtensionKey")}</dt>
        <dd>{channel.extensionKey}</dd>
        <dt className="text-muted-foreground">{t("channelDaemonKey")}</dt>
        <dd>{channel.daemonKey}</dd>
        <dt className="text-muted-foreground">{t("channelSuiteLabel")}</dt>
        <dd className="text-muted-foreground">{t("channelSuiteValue")}</dd>
      </dl>
    </Row>
  );
}

function TokenRow(): React.ReactElement {
  const { t } = useI18n();
  const token = useToken();
  const [value, setValue] = useState("");
  const invalid = value !== "" && !validToken(value.trim());
  const saveToken = async (next: string): Promise<void> => {
    await storeToken(next);
    setValue("");
    toastManager.add({ title: t("tokenUpdated"), type: "success" });
  };
  return (
    <div className="px-5 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <label className="font-medium text-[13px]" htmlFor="token">
          {t("tokenLabel")}
        </label>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {token ? t("tokenSaved", { token: masked(token) }) : t("tokenEmpty")}
        </span>
      </div>
      <form
        className="mt-2.5 flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void saveToken(value.trim());
        }}
      >
        <Input
          aria-invalid={invalid || undefined}
          autoComplete="off"
          className="font-mono"
          id="token"
          onChange={(event) => setValue(event.target.value)}
          placeholder={t("tokenPlaceholder")}
          size="sm"
          spellCheck={false}
          type="password"
          value={value}
        />
        <Button disabled={!validToken(value.trim())} size="sm" type="submit" variant="outline">
          {t("save")}
        </Button>
      </form>
    </div>
  );
}

function AccessRow({ grant }: { grant: Grant }): React.ReactElement {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let epoch = 0;
    const read = () => {
      const ver = ++epoch;
      void access(grant).then((value) => {
        if (ver === epoch) setEnabled(value === "available");
      });
    };
    read();
    chrome.permissions.onAdded.addListener(read);
    chrome.permissions.onRemoved.addListener(read);
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && "access." + grant in changes) read();
    };
    chrome.storage.onChanged.addListener(changed);
    return () => {
      epoch++;
      chrome.permissions.onAdded.removeListener(read);
      chrome.permissions.onRemoved.removeListener(read);
      chrome.storage.onChanged.removeListener(changed);
    };
  }, [grant]);
  const id = "access-" + grant;
  return (
    <Row
      description={grant === "suggestions" ? t("suggestHelp") : undefined}
      htmlFor={id}
      label={t(labels[grant])}
    >
      <Switch
        checked={enabled === true}
        data-access={grant}
        disabled={saving || enabled === undefined}
        id={id}
        onCheckedChange={(value) => {
          setSaving(true);
          void setAccess(grant, value)
            .catch(() => toastManager.add({ title: t("accessError"), type: "error" }))
            .finally(() => setSaving(false));
        }}
      />
    </Row>
  );
}

function useGrantedCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let epoch = 0;
    const refresh = () => {
      const v = ++epoch;
      void Promise.all(ALL_GRANTS.map((g) => access(g))).then((vals) => {
        if (v === epoch) setCount(vals.filter((x) => x === "available").length);
      });
    };
    refresh();
    chrome.permissions.onAdded.addListener(refresh);
    chrome.permissions.onRemoved.addListener(refresh);
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && Object.keys(changes).some((k) => k.startsWith("access."))) refresh();
    };
    chrome.storage.onChanged.addListener(changed);
    return () => {
      epoch++;
      chrome.permissions.onAdded.removeListener(refresh);
      chrome.permissions.onRemoved.removeListener(refresh);
      chrome.storage.onChanged.removeListener(changed);
    };
  }, []);
  return count;
}

export function Settings({
  activeTab,
  pending,
  onSelectTab,
}: {
  activeTab: SettingsTab;
  pending: PendingQueueItem[];
  onSelectTab: (tab: SettingsTab) => void;
}): React.ReactElement {
  const { t } = useI18n();
  const connection = useConnection();
  const versions = connection?.versions;
  const preferences = usePreferences();
  const releaseCheck = useReleaseCheck();
  const cache = releaseCheck?.releaseCache;
  const checksEnabled = releaseCheck !== undefined && releaseCheck.checkForReleases !== false;
  const token = useToken();
  const { entries: skills, error: skillError, loading: skillsLoading, refresh } = useSkills(token);
  const skillStatus = !token
    ? "state_unpaired"
    : (skillError ?? (skillsLoading ? "skillsLoading" : "skillsEmpty"));
  const running = useDaemon(activeTab === "doctor")?.running;
  const channel = connection?.state === "connected" ? connection.channel : undefined;
  const [scripts, requestScripts] = useUserScripts();
  const grantedCount = useGrantedCount();
  const [permQuery, setPermQuery] = useState("");
  const [pagesOpen, setPagesOpen] = useState(false);
  const [selectedQueueId, setSelectedQueueId] = useState<string>();
  const selectedQueue = pending.find((item) => item.id === selectedQueueId);
  const panelClass = (kind: PendingQueueItem["kind"]): string =>
    !selectedQueue || selectedQueue.kind === kind ? "contents" : "hidden";

  const paused = connection?.state === "paused";
  const tabHeadingKey = {
    settings: "navOverview",
    approvals: "navApprovals",
    permissions: "navPermissions",
    doctor: "navDoctor",
    advanced: "navAdvanced",
  } as const satisfies Record<SettingsTab, string>;

  const togglePause = (): void => {
    void chrome.storage.local.set({ paused: !paused });
  };

  const normalizedQuery = permQuery.trim().toLowerCase();
  const filterGrants = (list: Grant[]): Grant[] =>
    list.filter((g) => !normalizedQuery || t(labels[g]).toLowerCase().includes(normalizedQuery));
  const filteredRead = filterGrants(READ_GRANTS);
  const filteredWrite = filterGrants(WRITE_GRANTS);

  return (
    <div className="flex flex-col">
      <PageTitle
        meta={`${daemonOrigin.replace("http://", "")} / v${version}`}
        title={t(tabHeadingKey[activeTab])}
      />

      <div className="grid grid-cols-1 divide-y divide-border border-b border-border bg-(--omw-rail) md:grid-cols-3 md:divide-x md:divide-y-0">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
          <div>
            <div className="font-mono text-[10.5px] text-muted-foreground">
              {t("telemetryConnection")}
            </div>
            <div className="mt-1">{connection && <ConnectionLabel state={connection.state} />}</div>
          </div>
          <Button
            disabled={!token}
            onClick={togglePause}
            size="xs"
            variant={paused ? "default" : "outline"}
          >
            {t(paused ? "resume" : "pause")}
          </Button>
        </div>

        <div className="px-5 py-3">
          <div className="font-mono text-[10.5px] text-muted-foreground">{t("telemetryQueue")}</div>
          <div className="mt-1 font-mono text-xs font-medium tabular-nums">
            {pending.length > 0 ? (
              <button
                className="text-live-ink hover:underline"
                onClick={() => onSelectTab("approvals")}
                type="button"
              >
                {t("queuePendingCount", { count: pending.length })}
              </button>
            ) : (
              <span>{t("queueIdle")}</span>
            )}
          </div>
        </div>

        <div className="px-5 py-3">
          <div className="font-mono text-[10.5px] text-muted-foreground">
            {t("telemetryCapabilities")}
          </div>
          <div className="mt-1 font-mono text-xs font-medium tabular-nums">
            {t("capSummary", { enabled: grantedCount, skills: skills?.length ?? "—" })}
          </div>
        </div>
      </div>

      {activeTab === "settings" && (
        <div className="flex flex-col">
          <SectionBand mutedBand={false} title={t("groupConnection")} />
          <HairlineList>
            <Row label={t("status")}>
              {connection && <ConnectionLabel state={connection.state} />}
            </Row>
            {versions && (
              <Row description={t(peerMessage(versions))} label={t("peerVersions")}>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {versions.extension} / {versions.daemon ?? "?"}
                </span>
              </Row>
            )}
            {channel && <ChannelRow channel={channel} />}
          </HairlineList>

          <SectionBand title={t("releaseGroup")} />
          <HairlineList>
            <Row
              description={t("releaseCheckDescription")}
              htmlFor="release-check"
              label={t("releaseCheckLabel")}
            >
              <Switch
                checked={checksEnabled}
                disabled={!releaseCheck}
                id="release-check"
                onCheckedChange={(enabled) =>
                  void chrome.storage.local.set({ checkForReleases: enabled })
                }
              />
            </Row>
            {checksEnabled && (
              <div className="space-y-2 px-5 py-2.5">
                {cache?.unavailable ? (
                  <p className="text-muted-foreground text-xs" role="status">
                    {cache.latest
                      ? t("releaseUnavailableCached", { version: cache.latest })
                      : t("releaseUnavailable")}
                  </p>
                ) : cache?.latest ? (
                  <p className="text-muted-foreground text-xs" role="status">
                    {t("releaseLatest", { version: cache.latest })}
                  </p>
                ) : (
                  <p className="text-muted-foreground text-xs" role="status">
                    {t("releaseWaiting")}
                  </p>
                )}
                <ReleaseNotice check={releaseCheck} daemon={versions?.daemon} />
              </div>
            )}
          </HairlineList>

          <SectionBand title={t("groupPages")} />
          <HairlineList>
            <Row
              description={t("activityDescription")}
              htmlFor="activity"
              label={t("activityLabel")}
            >
              <Switch
                checked={preferences?.activityLayer ?? true}
                id="activity"
                onCheckedChange={(on) => void setPreference("activityLayer", on)}
              />
            </Row>
            <Row description={t("adblockDescription")} htmlFor="adblock" label={t("adblockLabel")}>
              <Switch
                checked={preferences?.adblock ?? false}
                id="adblock"
                onCheckedChange={(on) => void setPreference("adblock", on)}
              />
            </Row>
            {isFirefox && (
              <Row description={t("scriptsDescription")} label={t("scriptsLabel")}>
                {scripts ? (
                  <span className="text-muted-foreground text-xs">{t("allowed")}</span>
                ) : (
                  <Button id="user-scripts" onClick={requestScripts} size="xs" variant="outline">
                    {t("allowScripts")}
                  </Button>
                )}
              </Row>
            )}
          </HairlineList>

          <SectionBand
            action={
              <Button
                className="max-w-full whitespace-normal max-sm:h-auto max-sm:min-h-7 max-sm:px-1 max-sm:text-xs"
                disabled={!token || skillsLoading}
                onClick={() => {
                  void refresh().then((ok) => {
                    if (ok) toastManager.add({ title: t("skillsRefreshed"), type: "success" });
                  });
                }}
                size="xs"
                variant="ghost"
              >
                <RefreshCwIcon aria-hidden className="size-[14px]" />
                {t("skillsRefresh")}
              </Button>
            }
            meta={skills ? `${skills.length}` : undefined}
            title={t("skillsTitle")}
          />
          <HairlineList className="border-b-0">
            {skills && skills.length > 0 ? (
              skills.map((sk) => (
                <Row description={sk.dir} key={sk.dir} label={sk.client}>
                  <span className="font-mono text-xs text-success tabular-nums">v{sk.version}</span>
                </Row>
              ))
            ) : (
              <p
                className="px-5 py-3 text-muted-foreground text-xs"
                role={skillError ? "alert" : "status"}
              >
                {t(skillStatus)}
              </p>
            )}
          </HairlineList>
        </div>
      )}

      {activeTab === "approvals" && (
        <div className="grid min-h-[420px] divide-y divide-border md:grid-cols-[236px_minmax(0,1fr)] md:divide-x md:divide-y-0">
          <aside className="flex min-w-0 flex-col divide-y divide-border bg-(--omw-rail)">
            <div>
              <div className="flex items-center justify-between px-4 py-2 type-caption text-muted-foreground">
                <span>{t("triageQueueHeading")}</span>
                <span className="font-mono tabular-nums">{pending.length}</span>
              </div>
              <div className="divide-y divide-border border-t border-border">
                {pending.length === 0 ? (
                  <div className="px-4 py-3 text-xs text-muted-foreground">{t("triageEmpty")}</div>
                ) : (
                  pending.map((item) => {
                    const selected = selectedQueueId === item.id;
                    return (
                      <button
                        aria-pressed={selected}
                        className={cn(
                          "relative flex w-full flex-col gap-0.5 px-4 py-2.5 text-start transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                          selected ? "bg-background" : "hover:bg-(--omw-fill)",
                        )}
                        data-queue-kind={item.kind}
                        key={item.id}
                        onClick={() => setSelectedQueueId(item.id)}
                        type="button"
                      >
                        {selected && (
                          <span
                            aria-hidden
                            className="absolute start-0 top-0 bottom-0 w-[2px] bg-live"
                          />
                        )}
                        <span className="font-medium text-xs text-foreground">{t(item.title)}</span>
                        {item.subtitle && (
                          <bdi
                            className="truncate font-mono text-[11px] text-muted-foreground"
                            title={item.subtitle}
                          >
                            {item.subtitle}
                          </bdi>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div>
              <button
                aria-pressed={!selectedQueue}
                className={cn(
                  "relative flex w-full items-center justify-between px-4 py-2.5 text-start text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  !selectedQueue
                    ? "bg-background text-foreground"
                    : "text-muted-foreground hover:bg-(--omw-fill) hover:text-foreground",
                )}
                onClick={() => setSelectedQueueId(undefined)}
                type="button"
              >
                {!selectedQueue && (
                  <span
                    aria-hidden
                    className="absolute start-0 top-0 bottom-0 w-[2px] bg-primary"
                  />
                )}
                <span>{t("triageReviewsHeading")}</span>
              </button>
            </div>
          </aside>

          <div className="flex min-w-0 flex-col gap-5 bg-background p-5">
            <div className={panelClass("bookmark")}>
              <Approval />
            </div>
            <div className={panelClass("migration")}>
              <MigrationPanel />
            </div>
            <div className={panelClass("file")}>
              <FileReview />
            </div>
            <div className={panelClass("tabs")}>
              <TabApproval />
            </div>
            <div className={panelClass("watch")}>
              <WatchApproval />
            </div>
            <div className={panelClass("workspace")}>
              <WorkspacePanel />
            </div>
            <div className={panelClass("inbox")}>
              <Inbox />
            </div>
            <div className={selectedQueue ? "hidden" : "contents"}>
              <RecoveryList />
            </div>
          </div>
        </div>
      )}

      {activeTab === "permissions" && (
        <div className="flex flex-col">
          <div className="flex flex-wrap items-center gap-3 border-b border-border bg-background px-5 py-2.5">
            <div className="relative min-w-[200px] flex-1">
              <SearchIcon
                aria-hidden
                className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                aria-label={t("filterPermissionsPlaceholder")}
                className="ps-8"
                onChange={(e) => setPermQuery(e.target.value)}
                placeholder={t("filterPermissionsPlaceholder")}
                size="sm"
                value={permQuery}
              />
            </div>
            <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground tabular-nums">
              <ShieldCheckIcon aria-hidden className="size-3.5 text-success" />
              {t("permCountSummary", { enabled: grantedCount, total: ALL_GRANTS.length })}
            </div>
          </div>

          {filteredRead.length > 0 && (
            <>
              <SectionBand meta={`${filteredRead.length}`} title={t("permGroupRead")} />
              <HairlineList>
                {filteredRead.map((grant) => (
                  <AccessRow grant={grant} key={grant} />
                ))}
              </HairlineList>
            </>
          )}

          {filteredWrite.length > 0 && (
            <>
              <SectionBand meta={`${filteredWrite.length}`} title={t("permGroupWrite")} />
              <HairlineList>
                {filteredWrite.map((grant) => (
                  <AccessRow grant={grant} key={grant} />
                ))}
              </HairlineList>
            </>
          )}

          {!normalizedQuery && (
            <Collapsible onOpenChange={setPagesOpen} open={pagesOpen}>
              <CollapsibleTrigger className="omw-row-hover flex w-full items-center justify-between border-b border-border bg-background px-5 py-2.5 text-start">
                <div>
                  <div className="type-caption text-muted-foreground">{t("permGroupPages")}</div>
                  <div className="mt-0.5 text-muted-foreground text-xs">
                    {t("activityLabel")} / {t("adblockLabel")}
                  </div>
                </div>
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
                    pagesOpen && "rotate-90",
                  )}
                />
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <HairlineList className="border-b-0">
                  <Row
                    description={t("activityDescription")}
                    htmlFor="perm-activity"
                    label={t("activityLabel")}
                  >
                    <Switch
                      checked={preferences?.activityLayer ?? true}
                      id="perm-activity"
                      onCheckedChange={(on) => void setPreference("activityLayer", on)}
                    />
                  </Row>
                  <Row
                    description={t("adblockDescription")}
                    htmlFor="perm-adblock"
                    label={t("adblockLabel")}
                  >
                    <Switch
                      checked={preferences?.adblock ?? false}
                      id="perm-adblock"
                      onCheckedChange={(on) => void setPreference("adblock", on)}
                    />
                  </Row>
                </HairlineList>
              </CollapsiblePanel>
            </Collapsible>
          )}
        </div>
      )}

      {activeTab === "doctor" && (
        <div className="flex flex-col">
          <SectionBand title={t("doctorTitle")} />
          <HairlineList className="border-b-0">
            <Row description={t("doctorLoopbackDetail")} label={t("doctorLoopback")}>
              <StatusLabel tone={running === undefined ? "muted" : running ? "success" : "danger"}>
                {t(
                  running === undefined
                    ? "state_connecting"
                    : running
                      ? "daemonRunning"
                      : "state_offline",
                )}
              </StatusLabel>
            </Row>
            <Row
              description={channel?.encrypted ? t("doctorChannelDetail") : undefined}
              label={t("doctorChannel")}
            >
              <StatusLabel tone={channel?.encrypted ? "success" : "muted"}>
                {t(
                  !channel
                    ? "doctorUnknown"
                    : channel.encrypted
                      ? "doctorEncrypted"
                      : "doctorPlain",
                )}
              </StatusLabel>
            </Row>
            <Row
              description={versions ? t(peerMessage(versions)) : undefined}
              label={t("doctorVersions")}
            >
              <StatusLabel
                tone={
                  !versions || versions.compatibility === "unknown-release"
                    ? "muted"
                    : versions.compatibility === "incompatible-protocol"
                      ? "danger"
                      : "success"
                }
              >
                {versions
                  ? `${versions.extension} / ${versions.daemon ?? "?"}`
                  : t("doctorUnknown")}
              </StatusLabel>
            </Row>
            <Row
              description={
                skills ? t("doctorSkillsDetail", { count: skills.length }) : t(skillStatus)
              }
              label={t("doctorSkills")}
            >
              <StatusLabel tone={skills && skills.length > 0 ? "success" : "muted"}>
                {skills ? `${skills.length}` : "—"}
              </StatusLabel>
            </Row>
            <Row description={t("doctorQueueDetail")} label={t("doctorQueue")}>
              <StatusLabel tone={pending.length > 0 ? "live" : "muted"}>
                {t("queuePendingCount", { count: pending.length })}
              </StatusLabel>
            </Row>
          </HairlineList>
        </div>
      )}

      {activeTab === "advanced" && (
        <div className="flex flex-col">
          <SectionBand title={t("groupAdvanced")} />
          <HairlineList>
            <Row description={t("pairDiscoverBody")} label={t("rePairAction")}>
              <Button
                onClick={() => (location.hash = "#setup?repair=1")}
                size="sm"
                variant="outline"
              >
                <KeyRoundIcon aria-hidden />
                {t("openSetup")}
              </Button>
            </Row>
            <TokenRow />
          </HairlineList>
          <SectionBand title={t("forgetLabel")} />
          <HairlineList className="border-b-0">
            <Row description={t("forgetDescription")} label={t("forgetLabel")}>
              <Button
                disabled={!token}
                onClick={() => void chrome.storage.local.remove(["token", "paused", "channel"])}
                size="sm"
                variant="destructive-outline"
              >
                <Trash2Icon aria-hidden />
                {t("forget")}
              </Button>
            </Row>
          </HairlineList>
        </div>
      )}
    </div>
  );
}
