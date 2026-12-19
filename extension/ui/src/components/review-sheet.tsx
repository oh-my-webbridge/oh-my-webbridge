import { Clock3, type LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { useConnection } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";
import { connectionTone } from "@/components/status-label";

type Sheet = {
  id?: string;
  icon: LucideIcon;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
};

export function ReviewSheet({ id, icon: Icon, title, subtitle, children }: Sheet) {
  const heading = useId();
  const state = useConnection()?.state;
  const { t } = useI18n();
  return (
    <section
      aria-labelledby={heading}
      id={id}
      data-review=""
      className="@container min-w-0 rounded-xl border bg-card text-sm text-card-foreground wrap-anywhere"
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 pt-5 @lg:px-6 @lg:pt-6">
        <div className="flex min-w-0 flex-[1_1_16rem] gap-3">
          <Icon aria-hidden className="mt-1 size-4 shrink-0" />
          <div className="min-w-0">
            <h2
              id={heading}
              className="text-[1.125rem] font-semibold leading-6 tracking-tight text-balance"
            >
              {title}
            </h2>
            {subtitle && <div className="mt-1 text-sm text-muted-foreground">{subtitle}</div>}
          </div>
        </div>
        {state && (
          <span className="inline-flex items-center gap-2 text-xs leading-6 text-muted-foreground">
            <span
              aria-hidden
              className={
                "size-2 rounded-full " +
                {
                  success: "bg-success",
                  muted: "bg-muted-foreground",
                  danger: "bg-destructive",
                  live: "bg-live",
                }[connectionTone[state]]
              }
            />
            {t(`state_${state}`)}
          </span>
        )}
      </header>
      <div className="flex min-w-0 flex-col gap-4 px-5 py-5 @lg:px-6 @lg:pb-6 [&_input]:accent-primary [&_input[type=checkbox]]:size-4 [&_input[type=radio]]:size-4 [&_label:has(input)]:cursor-pointer [&_button]:h-auto [&_button]:min-h-9 [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:py-2 [&_[role=alert]]:text-destructive-foreground">
        {children}
      </div>
    </section>
  );
}

type Bar = { expires?: number; notice?: ReactNode; children: ReactNode };

export function ReviewBar({ expires, notice, children }: Bar) {
  const { t, language } = useI18n();
  const hint =
    notice ??
    (expires !== undefined && (
      <time className="tabular-nums" dateTime={new Date(expires).toISOString()}>
        {t("backupExpires")} {new Date(expires).toLocaleTimeString(language)}
      </time>
    ));
  return (
    <footer className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
      {hint && (
        <div className="me-auto flex min-w-0 flex-[1_1_9rem] items-start gap-2 text-xs text-muted-foreground">
          <Clock3 aria-hidden className="size-4 shrink-0" />
          {hint}
        </div>
      )}
      <div className="flex max-w-full flex-wrap items-center justify-end gap-2">{children}</div>
    </footer>
  );
}
