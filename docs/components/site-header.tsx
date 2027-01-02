import GithubOriginal from "devicons-react/icons/GithubOriginal";
import { Star } from "lucide-react";
import Link from "next/link";
import { iconButton } from "./icon-button";
import { LanguageMenu } from "./language-menu";
import { ThemeMenu } from "./theme-menu";
import { Wordmark } from "./wordmark";
import type { Locale } from "@/lib/i18n";
import { siteText } from "@/lib/layout.shared";
import { repositoryUrl, siteName } from "@/lib/shared";

/**
 * The site header from design.md: the brand and the developer preview mark on the left;
 * repository, language and theme on the right.
 */
export function SiteHeader({ locale }: { locale: Locale }) {
  const text = siteText[locale];
  return (
    <header className="sticky top-0 z-40 h-(--omw-header-height) border-b bg-fd-background/75 backdrop-blur-lg backdrop-saturate-150">
      <div className="mx-auto flex h-full max-w-(--fd-layout-width) items-center justify-between gap-2 px-3 sm:px-6">
        <Link
          href={`/${locale}`}
          className="@container flex min-w-0 flex-1 items-center gap-3 rounded-(--radius) max-md:min-h-11"
        >
          <Wordmark className="h-[18px]" label={siteName} />{" "}
          <span
            aria-hidden="true"
            className="hidden h-4 w-px shrink-0 bg-fd-border @min-[11rem]:block"
          />{" "}
          <span className="hidden shrink-0 text-sm text-fd-muted-foreground @min-[11rem]:inline">
            {text.byline}
          </span>{" "}
          <span className="hidden shrink-0 text-xs text-fd-muted-foreground @min-[22rem]:inline">
            {text.previewTitle}
          </span>
        </Link>
        <nav
          className="flex items-center gap-1 max-sm:gap-0 max-sm:[&>*]:size-[44px] max-sm:[&>*]:min-h-[44px] max-sm:[&>*]:min-w-[44px]"
          aria-label={text.byline}
        >
          <a
            href={repositoryUrl}
            className={`${iconButton} sm:w-auto sm:px-2.5`}
            aria-label={text.repository}
            title={text.repository}
            target="_blank"
            rel="noreferrer"
          >
            <GithubOriginal aria-hidden="true" size={18} className="dark:invert" />
            <span className="hidden text-sm font-medium sm:inline">GitHub</span>
          </a>
          <a
            href={repositoryUrl}
            className={`${iconButton} hidden! hover:text-amber-500 sm:inline-flex! dark:hover:text-amber-400`}
            aria-label={text.star}
            title={text.star}
            target="_blank"
            rel="noreferrer"
          >
            <Star aria-hidden="true" />
          </a>
          <LanguageMenu locale={locale} />
          <ThemeMenu locale={locale} />
        </nav>
      </div>
    </header>
  );
}
