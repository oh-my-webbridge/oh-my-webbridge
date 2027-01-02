import Apple from "devicons-react/icons/AppleOriginal";
import Linux from "devicons-react/icons/LinuxOriginal";
import PowerShell from "devicons-react/icons/PowershellOriginal";
import { ArrowUpRight } from "lucide-react";
import { Accordion, Accordions } from "fumadocs-ui/components/accordion";
import { Cards } from "fumadocs-ui/components/card";
import { CodeBlock, Pre } from "fumadocs-ui/components/codeblock";
import { File, Files, Folder } from "fumadocs-ui/components/files";
import { Step, Steps } from "fumadocs-ui/components/steps";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import { TypeTable } from "fumadocs-ui/components/type-table";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import type { ComponentProps } from "react";
import { Callout } from "./callout";
import { Card } from "./card";
import { Demo } from "./demo";
import { Figure } from "./figure";
import { chromiumRequirement, stores } from "@/lib/browser-stores";
import { BrowserLogo, iconComponents } from "@/lib/icons";
import { routeHref } from "@/lib/shared";

const DefaultLink = defaultMdxComponents.a;

function DocsLink({ href, children, ...props }: ComponentProps<"a">) {
  const store = href && stores.get(href);
  if (!store)
    return (
      <DefaultLink {...props} href={href === undefined ? href : routeHref(href)}>
        {children}
      </DefaultLink>
    );
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer"
      className="not-prose flex min-h-16 flex-1 basis-56 items-center gap-3 rounded-(--radius) border border-fd-border bg-fd-card px-4 py-3 font-medium text-fd-foreground no-underline transition-colors hover:border-fd-primary/60 hover:bg-fd-accent focus-visible:outline-2 focus-visible:outline-offset-2 active:bg-fd-accent motion-reduce:transition-none"
    >
      <BrowserLogo browser={store.browser} size={36} />
      <span className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
        {children}
        <span className="text-sm font-normal text-fd-muted-foreground">{store.requirement}</span>
      </span>
      <ArrowUpRight
        aria-hidden="true"
        size={16}
        strokeWidth={1.75}
        className="ms-auto shrink-0 text-fd-muted-foreground"
      />
    </a>
  );
}

type PreProps = ComponentProps<"pre"> & { "data-label"?: string };

/** A code block whose scroll region `rehypeCodeLabels` has named. */
function LabelledPre({ "data-label": label, children, ref: _ref, ...props }: PreProps) {
  if (label === undefined) throw new Error("A code block reached the page without a label.");
  return (
    <CodeBlock {...props} viewportProps={{ "aria-label": label }}>
      <Pre>{children}</Pre>
    </CodeBlock>
  );
}

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    ...iconComponents,
    a: DocsLink,
    BrowserLogo: ({ browser }: ComponentProps<typeof BrowserLogo>) => (
      <span className="not-prose me-1.5 inline-block align-middle">
        <BrowserLogo browser={browser} size={20} />
      </span>
    ),
    ChromiumRequirement: () => chromiumRequirement,
    StoreLinks: ({ children }: ComponentProps<"div">) => (
      <div className="not-prose my-5 [&>p]:flex [&>p]:flex-wrap [&>p]:gap-3">{children}</div>
    ),
    UnixShell: () => (
      <span aria-hidden="true" className="me-2 inline-flex gap-1.5 align-middle">
        <Apple className="dark:invert" />
        <Linux />
      </span>
    ),
    PowerShell: () => <PowerShell aria-hidden="true" className="me-2 inline-block align-middle" />,
    pre: LabelledPre,
    Accordion,
    Accordions,
    Callout,
    Card,
    // design.md: 16px between cards.
    Cards: (props: ComponentProps<typeof Cards>) => <Cards {...props} className="gap-4" />,
    Demo,
    Figure,
    File,
    Files,
    Folder,
    Step,
    Steps,
    // The panel is drawn on the tabs card, not as an inner rounded surface.
    Tab: (props: ComponentProps<typeof Tab>) => (
      <Tab {...props} className="rounded-none bg-transparent" />
    ),
    // The tab list and the panel are one card; the panel holds no nested card.
    Tabs: (props: ComponentProps<typeof Tabs>) => (
      <Tabs {...props} className="rounded-(--radius-card) bg-fd-card [&>[role=tablist]]:border-b" />
    ),
    TypeTable,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
