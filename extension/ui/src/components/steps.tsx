import { CheckIcon } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type * as React from "react";
import { Spinner } from "@/components/ui/spinner";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type StepState = "done" | "current" | "upcoming";

const spring = { type: "spring", bounce: 0, duration: 0.35 } as const;

export function Steps({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <ol className="divide-y divide-border border-b border-border bg-background">{children}</ol>
  );
}

export function Step({
  index,
  title,
  state,
  summary,
  busy = false,
  children,
}: {
  index: number;
  title: string;
  state: StepState;
  // One line shown under a finished step's title.
  summary?: string;
  // The step waits for a result that the extension observes.
  busy?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const reduced = useReducedMotion();
  const { t } = useI18n();
  return (
    <li
      aria-current={state === "current" ? "step" : undefined}
      className="flex gap-[8px] px-[12px] py-4 sm:gap-3.5 sm:px-5"
    >
      <span
        className={cn(
          "relative mt-0.5 flex size-[22px] shrink-0 items-center justify-center rounded-full font-semibold text-[11px] tabular-nums transition-colors",
          state === "done" && "bg-success text-background",
          state === "current" && "bg-primary text-primary-foreground",
          state === "upcoming" && "border border-input text-muted-foreground",
        )}
      >
        <AnimatePresence initial={false} mode="popLayout">
          {state === "done" ? (
            <motion.span
              animate={{ opacity: 1, scale: 1 }}
              initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
              key="done"
              transition={spring}
            >
              <CheckIcon aria-hidden className="size-[14px]" strokeWidth={2.5} />
            </motion.span>
          ) : state === "current" && busy ? (
            <motion.span animate={{ opacity: 1 }} initial={{ opacity: 0 }} key="busy">
              <Spinner className="size-[14px]" />
            </motion.span>
          ) : (
            <motion.span animate={{ opacity: 1 }} initial={{ opacity: 0 }} key="index">
              {index}
            </motion.span>
          )}
        </AnimatePresence>
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <h2
            className={cn(
              "text-[14px] font-semibold leading-5",
              state === "upcoming" && "font-medium text-muted-foreground",
            )}
          >
            {title}
          </h2>
          {state === "done" && (
            <span className="font-mono text-[11px] text-success">{t("stepDone")}</span>
          )}
        </div>
        {state === "done" && summary && (
          <p className="mt-0.5 text-muted-foreground text-xs">{summary}</p>
        )}
        <AnimatePresence initial={false}>
          {state === "current" && (
            <motion.div
              animate={reduced ? { opacity: 1 } : { height: "auto", opacity: 1 }}
              className="overflow-hidden"
              exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
              initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
              transition={reduced ? { duration: 0.14 } : spring}
            >
              <div className="flex flex-col gap-3 pt-3 pb-1">{children}</div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </li>
  );
}
