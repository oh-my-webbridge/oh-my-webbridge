import { htmlLang, type Locale } from "./i18n";
import { absoluteUrl, pageImagePath, pageMarkdownPath, repositoryUrl, siteName } from "./shared";
import { type DocsPage, pageAlternates } from "./source";

const website = {
  "@type": "WebSite",
  "@id": absoluteUrl("/#website"),
  url: absoluteUrl("/"),
  name: siteName,
  alternateName: "omw",
  inLanguage: Object.values(htmlLang),
};

function JsonLd({ data }: { data: object }) {
  const json = JSON.stringify({ "@context": "https://schema.org", ...data });
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: json.replaceAll("<", "\\u003c") }}
    />
  );
}

export function SiteMetadata() {
  return <JsonLd data={website} />;
}

export function ArticleMetadata({ page, locale }: { page: DocsPage; locale: Locale }) {
  const { canonical, languages } = pageAlternates(page);
  if (canonical !== languages[htmlLang[locale]]) return null;
  return (
    <JsonLd
      data={{
        "@type": "TechArticle",
        url: canonical,
        headline: page.data.title,
        description: page.data.description,
        inLanguage: htmlLang[locale],
        dateModified: page.data.lastModified,
        image: absoluteUrl(pageImagePath(page)),
        isPartOf: website,
        about: { "@type": "SoftwareSourceCode", name: siteName, codeRepository: repositoryUrl },
        encoding: {
          "@type": "MediaObject",
          encodingFormat: "text/markdown",
          contentUrl: absoluteUrl(pageMarkdownPath(page)),
        },
      }}
    />
  );
}
