import connected from "@oh-my-webbridge/brand/icons/small/toolbar-connected.svg";
import offline from "@oh-my-webbridge/brand/icons/small/toolbar-offline.svg";
import paused from "@oh-my-webbridge/brand/icons/small/toolbar-paused.svg";
import rejected from "@oh-my-webbridge/brand/icons/small/toolbar-error.svg";
import { Check, Clock3 } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useId, type ReactNode } from "react";
import { useConnection } from "@/lib/extension";
import { useI18n } from "@/lib/i18n";
import { connectionTone } from "@/components/status-label";

type Sheet = {
  id?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
};

const marks = { connected, offline, paused, rejected, connecting: offline, unpaired: offline };
const ApprovalCheck = motion.create(Check);
export const reviewSpring = { type: "spring", bounce: 0, duration: 0.35 } as const;

export function ReviewResult({ id, children }: { id?: string; children: ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      id={id}
      role="status"
      initial={{ opacity: 0, y: reduce ? 0 : 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reviewSpring}
      className="me-auto flex min-w-0 flex-[1_1_16rem] items-start gap-2 py-2 font-medium"
    >
      <ApprovalCheck
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-success"
        strokeDasharray="24"
        initial={reduce ? false : { strokeDashoffset: 24 }}
        animate={{ strokeDashoffset: 0 }}
        transition={{ duration: 0.24, ease: "easeOut" }}
      />
      {children}
    </motion.div>
  );
}

export function ReviewSheet({ id, title, subtitle, children }: Sheet) {
  const heading = useId();
  const reduce = useReducedMotion();
  const state = useConnection()?.state;
  const { t } = useI18n();
  return (
    <motion.section
      initial={{ opacity: 0, y: reduce ? 0 : 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reviewSpring}
      aria-labelledby={heading}
      id={id}
      data-review=""
      className="@container min-w-0 rounded-[14px] border bg-card text-sm text-card-foreground wrap-anywhere"
    >
      <header className="mx-5 flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b py-4 @lg:mx-6">
        <div className="flex min-w-0 flex-[1_1_16rem] gap-3">
          <motion.img
            alt=""
            aria-hidden
            draggable={false}
            key={state}
            src={marks[state ?? "offline"]}
            className="size-6 shrink-0 select-none"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18 }}
          />
          <div className="min-w-0">
            <h2 id={heading} className="type-title text-balance">
              {title}
            </h2>
            {subtitle && <div className="type-caption mt-1 text-muted-foreground">{subtitle}</div>}
          </div>
        </div>
        {state && (
          <motion.span
            key={state}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18 }}
            className="inline-flex items-center gap-2 text-xs leading-6 text-muted-foreground"
          >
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
          </motion.span>
        )}
      </header>
      <div className="flex min-w-0 flex-col gap-4 px-5 py-4 @lg:px-6 [&_input]:accent-primary [&_input[type=checkbox]]:size-4 [&_input[type=radio]]:size-4 [&_input:focus-visible]:outline-2 [&_input:focus-visible]:outline-offset-2 [&_input:focus-visible]:outline-ring [&_label:has(input)]:cursor-pointer [&_button]:h-auto [&_button]:min-h-9 [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:py-2 [&_button]:transition-[scale,opacity,box-shadow] [&_button]:duration-150 [&_button]:ease-[cubic-bezier(0.23,1,0.32,1)] motion-safe:[&_button:active:enabled:not(:focus-visible)]:scale-[.97] [&_[role=alert]]:text-destructive-foreground">
        {children}
      </div>
    </motion.section>
  );
}

type Bar = { expires?: number; notice?: ReactNode; result?: ReactNode; children?: ReactNode };

export function ReviewBar({ expires, notice, result, children }: Bar) {
  const { t, language } = useI18n();
  const hint =
    notice ??
    (expires !== undefined && (
      <time className="tabular-nums" dateTime={new Date(expires).toISOString()}>
        {t("reviewBy")} {new Date(expires).toLocaleTimeString(language)}
      </time>
    ));
  return (
    <footer className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
      {result ||
        (hint && (
          <div className="me-auto flex min-w-0 flex-[1_1_9rem] items-start gap-2 text-xs text-muted-foreground">
            <Clock3 aria-hidden className="size-4 shrink-0" />
            <span className="text-pretty">{hint}</span>
          </div>
        ))}
      {children && (
        <div className="flex max-w-full flex-wrap items-center justify-end gap-2">{children}</div>
      )}
    </footer>
  );
}
