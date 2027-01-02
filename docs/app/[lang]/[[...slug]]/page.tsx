import { ViewOptionsPopover } from "fumadocs-extras/page-actions";
import { GitChangelog } from "fumadocs-page-history/ui";
import {
  DocsBody,
  DocsPage,
  MarkdownCopyButton,
  PageLastUpdate,
} from "fumadocs-ui/layouts/docs/page";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getMDXComponents } from "@/components/mdx";
import { PreviewNotice } from "@/components/preview-notice";
import { ArticleMetadata } from "@/lib/discovery";
import { htmlLang, isLocale, type Locale } from "@/lib/i18n";
import { siteText } from "@/lib/layout.shared";
import { PAGE_HISTORY_IDS, pageHistoryToc, readPageHistory } from "@/lib/page-history";
import {
  absoluteUrl,
  pageImagePath,
  pageMarkdownPath,
  repository,
  repositoryUrl,
  siteName,
} from "@/lib/shared";
import { type DocsPage as Page, pageAlternates, source } from "@/lib/source";

export const dynamicParams = false;

/** The page action menu has English, Simplified and Traditional Chinese text. */
const pageActionLocale = {
  en: "en",
  "zh-tw": "zh-TW",
  "zh-cn": "zh-CN",
  "zh-hk": "zh-TW",
  "zh-mo": "zh-TW",
} as const satisfies Record<Locale, "en" | "zh-CN" | "zh-TW">;

export function generateStaticParams() {
  return source.generateParams("slug", "lang");
}

interface PageProps {
  params: Promise<{ lang: string; slug?: string[] }>;
}

async function resolvePage({ params }: PageProps): Promise<{ page: Page; locale: Locale }> {
  const { lang, slug } = await params;
  if (!isLocale(lang)) notFound();
  const page = source.getPage(slug, lang);
  if (!page) notFound();
  return { page, locale: lang };
}

export default async function DocPage(props: PageProps) {
  const { page, locale } = await resolvePage(props);
  const MDX = page.data.body;
  const markdownUrl = pageMarkdownPath(page);
  const [commits, { toc }] = await Promise.all([readPageHistory(page.path), page.data.load()]);
  return (
    <DocsPage
      toc={commits.length > 0 ? [...toc, ...pageHistoryToc] : toc}
      full={page.data.full}
      // The table of contents is the section navigation of the page, named by its heading.
      tableOfContent={{
        style: "clerk",
        container: { role: "navigation", "aria-labelledby": "toc-title" },
      }}
      // The sidebar page tree shows the hierarchy.
      breadcrumb={{ enabled: false }}
      className="px-[18px] pt-6 pb-16 wrap-anywhere sm:px-10 md:px-12 md:pt-10 lg:px-14"
    >
      {/* The Fumadocs title and description components carry their own sizes, so plain elements take the type roles. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-h1">{page.data.title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          {/* Both page actions link through Next.js, which adds basePath; they take unprefixed paths. */}
          <MarkdownCopyButton markdownUrl={markdownUrl} />
          <ViewOptionsPopover
            markdownUrl={markdownUrl}
            githubUrl={`${repositoryUrl}/blob/${repository.branch}/${repository.contentDir}/${page.path}`}
            // The prompt sent to an AI chat links the published Markdown copy, also in a local preview.
            pageUrl={absoluteUrl(markdownUrl)}
            locale={pageActionLocale[locale]}
          />
        </div>
      </div>
      {page.data.description !== undefined && (
        <p className="text-body text-fd-muted-foreground mt-1 max-w-3xl border-b pb-4">
          {page.data.description}
        </p>
      )}
      {page.slugs.length === 0 ? (
        <PreviewNotice locale={locale} />
      ) : (
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-fd-muted-foreground">
          <strong className="font-medium text-fd-foreground">
            {siteText[locale].previewTitle}
          </strong>
          {siteText[locale].previewWarning}
        </p>
      )}
      <DocsBody>
        <MDX components={getMDXComponents()} />
      </DocsBody>
      <ArticleMetadata page={page} locale={locale} />
      {commits.length > 0 ? (
        <GitChangelog
          commits={commits}
          locale={htmlLang[locale]}
          repository={{ url: repositoryUrl }}
          id={PAGE_HISTORY_IDS.history}
          contributorsId={PAGE_HISTORY_IDS.contributors}
          className="omw-page-history"
        />
      ) : (
        page.data.lastModified && <PageLastUpdate date={page.data.lastModified} />
      )}
    </DocsPage>
  );
}

function openGraphLocale(tag: string) {
  return tag === "en" ? "en_US" : tag.replace("-", "_");
}

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { page, locale } = await resolvePage(props);
  const section = siteText[locale].byline;
  const image = absoluteUrl(pageImagePath(page));
  const { canonical: url, languages } = pageAlternates(page);
  return {
    title:
      page.slugs.length === 0
        ? `${siteName} (omw) · ${siteText[locale].homeTitle}`
        : `${page.data.title} · ${siteName} ${section}`,
    description: page.data.description,
    alternates: {
      canonical: url,
      languages,
      types: { "text/markdown": absoluteUrl(pageMarkdownPath(page)) },
    },
    openGraph: {
      type: "article",
      siteName: `${siteName} ${section}`,
      title: page.data.title,
      description: page.data.description,
      url,
      locale: openGraphLocale(htmlLang[locale]),
      modifiedTime: page.data.lastModified?.toISOString(),
      alternateLocale: Object.keys(languages)
        .filter((tag) => tag !== "x-default" && tag !== htmlLang[locale])
        .map(openGraphLocale),
      images: [{ url: image, width: 1200, height: 630 }],
    },
    twitter: { card: "summary_large_image", images: [image] },
  };
}
