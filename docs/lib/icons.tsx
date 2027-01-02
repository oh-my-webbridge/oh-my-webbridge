import brave from "@browser-logos/brave/brave_128x128.png";
import chrome from "@browser-logos/chrome/chrome_128x128.png";
import edge from "@browser-logos/edge/edge_128x128.png";
import firefox from "@browser-logos/firefox/firefox_128x128.png";
import vivaldi from "@browser-logos/vivaldi/vivaldi_128x128.png";
import Windows11Original from "devicons-react/icons/Windows11Original";
import {
  ArrowRightLeft,
  BookOpen,
  Code,
  Globe,
  Layers,
  Lock,
  Monitor,
  MousePointerClick,
  Network,
  Plug,
  Rocket,
  Scale,
  ShieldBan,
  Terminal,
  Wrench,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";

const browserLogos = { brave, chrome, edge, firefox, vivaldi };

export function BrowserLogo({
  browser,
  size = 16,
}: {
  browser: keyof typeof browserLogos;
  size?: number;
}) {
  return (
    <img alt="" className="shrink-0" width={size} height={size} src={browserLogos[browser].src} />
  );
}

/**
 * Icons available to frontmatter and MDX. Unknown names fail the build.
 */
export const iconComponents = {
  Firefox: () => <BrowserLogo browser="firefox" />,
  Windows: () => <Windows11Original aria-hidden="true" />,
  Chrome: () => <BrowserLogo browser="chrome" />,
  ArrowRightLeft,
  BookOpen,
  Code,
  Globe,
  Layers,
  Lock,
  Monitor,
  MousePointerClick,
  Network,
  Plug,
  Rocket,
  Scale,
  ShieldBan,
  Terminal,
  Wrench,
  Zap,
};

type IconName = keyof typeof iconComponents;

function isIconName(name: string): name is IconName {
  return Object.hasOwn(iconComponents, name);
}

export function resolveIcon(name: string | undefined): ReactNode {
  if (name === undefined) return undefined;
  if (!isIconName(name)) throw new Error(`Unknown icon "${name}"; add it to docs/lib/icons.tsx.`);
  const Icon = iconComponents[name];
  return <Icon />;
}
