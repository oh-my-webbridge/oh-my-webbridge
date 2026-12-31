import type * as React from "react";
import { CopyButton } from "@/components/copy-button";
import { useI18n } from "@/lib/i18n";

// The command well: a sharp 6px monospace command block with a copy button.
export function CommandRow({ command }: { command: string }): React.ReactElement {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-2.5 rounded-[6px] border border-white/10 bg-well py-1.5 ps-3 pe-1.5 text-well-foreground">
      <span aria-hidden className="select-none font-mono text-xs opacity-50">
        $
      </span>
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap type-code [scrollbar-width:none]">
        {command}
      </code>
      <CopyButton
        className="text-well-foreground hover:bg-(--well-hover) data-pressed:bg-(--well-hover)"
        label={t("copyCommand")}
        value={command}
      />
    </div>
  );
}
