import type * as React from "react";
import { CopyButton } from "@/components/copy-button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { useI18n } from "@/lib/i18n";

const examples = ["summarize", "form", "research", "extract"] as const;

// Prompts to paste into an agent that has the oh-my-webbridge skill.
export function PromptExamples(): React.ReactElement {
  const { t } = useI18n();
  return (
    <Tabs aria-label={t("examples")} className="@container" defaultValue="summarize">
      <TabsList className="grid w-full grid-cols-1 gap-y-0.5 @min-[14rem]:grid-cols-2 @min-[26rem]:flex">
        {examples.map((name) => (
          <TabsTab className="px-1 text-sm @min-[26rem]:px-2.5" key={name} value={name}>
            {t(`example_${name}`)}
          </TabsTab>
        ))}
      </TabsList>
      {examples.map((name) => {
        const prompt = t(`example_${name}_prompt`);
        return (
          <TabsPanel key={name} value={name}>
            <div className="flex items-start gap-2 border border-border bg-(--omw-rail) py-2.5 ps-3.5 pe-1.5">
              <p className="min-w-0 flex-1 pt-0.5 text-sm leading-5">{prompt}</p>
              <CopyButton label={t("copyPrompt")} value={prompt} />
            </div>
          </TabsPanel>
        );
      })}
    </Tabs>
  );
}
