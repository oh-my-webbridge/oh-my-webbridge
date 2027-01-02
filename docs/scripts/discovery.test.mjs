import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import chrome from "../../extension/manifest.json" with { type: "json" };
import { htmlLang, i18n } from "../lib/i18n.ts";
import { basePath, siteOrigin } from "../site.config.ts";

const base = siteOrigin + basePath;
const read = (path) => readFile(`out/${path}`, "utf8");

await test("robots points to the published sitemap", async () => {
  const robots = await read("robots.txt");
  assert.ok(robots.includes(`Sitemap: ${base}/sitemap.xml`));
  assert.ok(robots.includes("Allow: /"));
});

await test("the default index and full text match the default language", async () => {
  for (const name of ["llms.txt", "llms-full.txt"]) {
    assert.equal(await read(name), await read(`md/${i18n.defaultLanguage}/${name}`));
  }
});

const sitemap = await read("sitemap.xml");
for (const lang of i18n.languages) {
  await test(`${lang} publishes localized pages and self-contained Markdown`, async () => {
    const home = `${base}/${lang}/`;
    const md = `${base}/md/${lang}/`;
    assert.ok(sitemap.includes(`<loc>${home}</loc>`));
    assert.ok(sitemap.includes(`hreflang="${htmlLang[lang]}" href="${home}"`));
    const fallback = `${base}/${i18n.defaultLanguage}/getting-started/`;
    assert.ok(sitemap.includes(`hreflang="x-default" href="${fallback}"`));
    const index = await read(`md/${lang}/llms.txt`);
    const full = await read(`md/${lang}/llms-full.txt`);
    assert.ok(index.includes(`${md}llms-full.txt`));
    assert.ok(full.includes(await read(`md/${lang}/content.md`)));
    assert.ok(full.includes(`${md}reference/actions/content.md#errors`));
    assert.ok(full.includes("https://chromewebstore.google.com/"));
    assert.ok(full.includes("https://addons.mozilla.org/"));
    const guide = await read(`md/${lang}/getting-started/content.md`);
    const page = await read(`${lang}/getting-started/index.html`);
    for (const output of [guide, page]) {
      assert.ok(output.includes(`Chromium ${chrome.minimum_chrome_version}+`));
      for (const url of ["edge://version", "brave://version", "vivaldi://about"])
        assert.ok(output.includes(url), url);
    }
    for (const browser of ["edge", "brave", "vivaldi"])
      assert.ok(page.includes(`${browser}_128x128.`), browser);
    assert.ok(full.includes(`${base}/media/`));
    assert.doesNotMatch(
      full,
      /<(?:Demo|Figure|Card|Tab|Accordion|StoreLinks|UnixShell|PowerShell|BrowserLogo|ChromiumRequirement)\b/u,
    );
  });
}
