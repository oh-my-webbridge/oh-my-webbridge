import { Check } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function ReviewChoice({ className, ...props }: ComponentProps<"input">) {
  return (
    <span className={cn("relative mt-0.5 grid size-4 shrink-0 place-items-center", className)}>
      <input
        {...props}
        type="checkbox"
        className="peer size-4 cursor-pointer appearance-none rounded-[3px] border border-muted-foreground bg-background transition-colors checked:border-primary checked:bg-primary disabled:cursor-default forced-colors:appearance-auto"
      />
      <Check
        aria-hidden
        className="pointer-events-none absolute size-4 text-primary-foreground opacity-0 transition-[opacity,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] peer-checked:opacity-100 motion-safe:scale-90 motion-safe:peer-checked:scale-100 forced-colors:hidden"
      />
    </span>
  );
}
