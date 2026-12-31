import { ArrowUpRightIcon, RefreshCwIcon } from "lucide-react";
import type * as React from "react";
import { BrandMark } from "@/components/brand-mark";
import { LanguageMenu } from "@/components/language-menu";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs";
import { version } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";

export type View = "setup" | "settings" | "approvals" | "permissions" | "doctor" | "advanced";
export type SettingsTab = Exclude<View, "setup">;

const docs = "https://oh-my-webbridge.github.io";

function CornerCrosshairs(): React.ReactElement {
  return (
    <>
      <span
        aria-hidden
        className="pointer-events-none absolute -top-1 -start-[5px] h-[9px] w-[9px]"
      >
        <span className="absolute start-1/2 top-0 bottom-0 w-px -translate-x-1/2 bg-(--omw-control)" />
        <span className="absolute top-1/2 start-0 end-0 h-px -translate-y-1/2 bg-(--omw-control)" />
      </span>
      <span aria-hidden className="pointer-events-none absolute -top-1 -end-[5px] h-[9px] w-[9px]">
        <span className="absolute start-1/2 top-0 bottom-0 w-px -translate-x-1/2 bg-(--omw-control)" />
        <span className="absolute top-1/2 start-0 end-0 h-px -translate-y-1/2 bg-(--omw-control)" />
      </span>
    </>
  );
}

export function RailPage({
  view,
  pendingCount = 0,
  onSelectTab,
  children,
}: {
  view: View;
  pendingCount?: number;
  onSelectTab?: (tab: SettingsTab) => void;
  children: React.ReactNode;
}): React.ReactElement {
  const { t } = useI18n();
  const isSettings = view !== "setup";
  const settingsTabs: { id: SettingsTab; label: string }[] = [
    { id: "settings", label: t("navOverview") },
    { id: "approvals", label: t("navApprovals") },
    { id: "permissions", label: t("navPermissions") },
    { id: "doctor", label: t("navDoctor") },
    { id: "advanced", label: t("navAdvanced") },
  ];

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="omw-chrome-glass sticky top-0 z-20 border-b border-border">
        <div className="mx-auto flex min-h-11 max-w-[820px] items-center justify-between gap-2 px-[12px] sm:px-5">
          <div className="@container flex min-w-0 flex-1 items-center gap-2 text-[13px]">
            <BrandMark className="size-[20px] shrink-0 rounded-[2px]" />
            <span className="truncate font-semibold @max-[100px]:sr-only">
              {t("extensionName")}
            </span>
            <span className="hidden text-muted-foreground sm:inline">/</span>
            <span className="hidden font-mono text-xs text-muted-foreground tabular-nums sm:inline">
              v{version}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
            {isSettings ? (
              <Button
                className="max-sm:px-1 max-sm:text-xs"
                onClick={() => {
                  location.hash = "#setup?repair=1";
                }}
                size="xs"
                variant="ghost"
              >
                <RefreshCwIcon aria-hidden className="max-sm:hidden" />
                {t("rePairAction")}
              </Button>
            ) : (
              <Button
                className="max-sm:px-1 max-sm:text-xs"
                onClick={() => {
                  location.hash = "#settings";
                }}
                size="xs"
                variant="ghost"
              >
                {t("navSettings")}
              </Button>
            )}
            <LanguageMenu className="w-auto max-md:px-1 max-md:[&>span]:sr-only max-md:[&>svg:last-child]:hidden" />
            <a
              aria-label={t("documentation")}
              className="inline-flex size-[28px] items-center justify-center rounded-[3px] text-muted-foreground transition-colors hover:bg-(--omw-fill) hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              href={docs}
              rel="noreferrer"
              target="_blank"
            >
              <ArrowUpRightIcon aria-hidden className="size-[16px]" />
            </a>
          </div>
        </div>

        {isSettings && onSelectTab && (
          <div className="mx-auto max-w-[820px] overflow-x-auto px-4 sm:px-5">
            <Tabs onValueChange={(value) => onSelectTab(value as SettingsTab)} value={view}>
              <TabsList className="gap-5" variant="underline">
                {settingsTabs.map((item) => (
                  <TabsTab
                    className="px-0.5 text-[13px]"
                    data-settings-tab={item.id}
                    key={item.id}
                    value={item.id}
                  >
                    {item.label}
                    {item.id === "approvals" && pendingCount > 0 && (
                      <span className="ms-1.5 font-mono text-[11px] font-semibold text-live-ink tabular-nums">
                        {pendingCount}
                      </span>
                    )}
                  </TabsTab>
                ))}
              </TabsList>
            </Tabs>
          </div>
        )}
      </header>

      <main className="mx-auto w-[calc(100%-16px)] max-w-[820px] wrap-anywhere">
        <div className="omw-spec-top relative min-h-[calc(100dvh-45px)] border-x border-border bg-background">
          <CornerCrosshairs />
          {children}
        </div>
      </main>
    </div>
  );
}

export function PageTitle({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: React.ReactNode;
  children?: React.ReactNode;
}): React.ReactElement {
  return (
    <header className="border-b border-border px-5 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h1 className="type-title-l">{title}</h1>
        {meta && (
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{meta}</span>
        )}
      </div>
      {children}
    </header>
  );
}
