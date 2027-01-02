import FirefoxPlain from "devicons-react/icons/FirefoxPlain";
import Windows11Original from "devicons-react/icons/Windows11Original";
import ChromePlain from "devicons-react/icons/ChromePlain";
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

/**
 * Icons available to frontmatter and MDX. Unknown names fail the build.
 */
export const iconComponents = {
  Firefox: () => <FirefoxPlain aria-hidden="true" color="currentColor" />,
  Windows: () => <Windows11Original aria-hidden="true" />,
  Chrome: () => <ChromePlain aria-hidden="true" color="currentColor" />,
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
