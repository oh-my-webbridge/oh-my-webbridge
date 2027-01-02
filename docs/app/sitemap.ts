import type { MetadataRoute } from "next";
import { absoluteUrl, pagePath } from "@/lib/shared";
import { pageAlternates, source } from "@/lib/source";

export const dynamic = "force-static";

/** Only canonical documents belong here. Translations link back to the same set of pages. */
export default function sitemap(): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [];
  for (const { pages } of source.getLanguages()) {
    for (const page of pages) {
      const { canonical, languages } = pageAlternates(page);
      if (canonical !== absoluteUrl(pagePath(page.url))) continue;
      entries.push({
        url: canonical,
        lastModified: page.data.lastModified,
        alternates: { languages },
      });
    }
  }
  return entries;
}
