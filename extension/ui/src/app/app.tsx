import { useEffect, useState } from "react";
import type * as React from "react";
import { Settings } from "@/app/settings";
import { Setup } from "@/app/setup";
import { RailPage, type SettingsTab, type View } from "@/components/rail-page";
import { ToastProvider } from "@/components/ui/toast";
import { usePendingQueues } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";

const viewOf = (hash: string): View => {
  const base = hash.split("?")[0] ?? "";
  switch (base) {
    case "#settings":
    case "#overview":
      return "settings";
    case "#approvals":
      return "approvals";
    case "#permissions":
      return "permissions";
    case "#doctor":
      return "doctor";
    case "#advanced":
      return "advanced";
    default:
      return "setup";
  }
};

export function App(): React.ReactElement {
  const { t } = useI18n();
  const [view, setView] = useState<View>(() => viewOf(location.hash));
  const pending = usePendingQueues();

  useEffect(() => {
    const changed = (): void => setView(viewOf(location.hash));
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);

  useEffect(() => {
    const titleKey = view === "setup" ? "setupTitle" : "settingsTitle";
    document.title = `${t(titleKey)} / ${t("extensionName")}`;
  }, [view, t]);

  const selectTab = (tab: SettingsTab): void => {
    location.hash = `#${tab}`;
    setView(tab);
  };

  return (
    <ToastProvider>
      <RailPage onSelectTab={selectTab} pendingCount={pending.length} view={view}>
        {view === "setup" ? (
          <Setup />
        ) : (
          <Settings activeTab={view} onSelectTab={selectTab} pending={pending} />
        )}
      </RailPage>
    </ToastProvider>
  );
}
