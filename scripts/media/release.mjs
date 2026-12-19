// Use the live bookmark review captured by media:features. Keep the browser
// surface intact, including the other profile and the confirmation deadline.
import { readFile } from "node:fs/promises";

export async function releaseCover(page, screenshot, output) {
  const [theme, wordmark, manifest] = await Promise.all([
    readFile("packages/brand/theme.css", "utf8"),
    readFile("packages/brand/icons/wordmark.svg"),
    readFile("package.json", "utf8"),
  ]);
  const pkg = JSON.parse(manifest);
  const version = process.env.OMW_RELEASE_PLAN
    ? JSON.parse(await readFile(process.env.OMW_RELEASE_PLAN, "utf8")).releases.find(
        (release) => release.name === pkg.name,
      ).newVersion
    : pkg.version;
  await page.setContent(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
  ${theme}
  * { box-sizing: border-box; }
  body { margin: 0; color: var(--omw-ink); font-family: var(--omw-font-sans); }
  main {
    display: grid; grid-template-columns: 420px 620px; align-items: center;
    gap: 40px; padding: 48px; width: max-content;
    background: var(--omw-canvas);
  }
  article { align-self: stretch; display: flex; flex-direction: column; }
  header { display: flex; align-items: center; gap: 20px; }
  header img { width: 114px; }
  span { font: 500 20px/1.2 var(--omw-font-mono); color: var(--omw-ink-secondary); }
  h1 { font-size: 56px; line-height: 1.07; letter-spacing: -.025em; font-weight: 650; margin: auto 0; }
  p { margin: 0; font-size: 22px; line-height: 1.38; color: var(--omw-ink-secondary); max-width: 365px; }
  .review { width: 620px; border-radius: 14px; box-shadow: var(--omw-shadow-float); }
</style></head>
<body><main>
  <article>
    <header><img alt="OMW" src="data:image/svg+xml;base64,${wordmark.toString("base64")}"><span>v${version}</span></header>
    <h1>Two profiles.<br>One reading list.</h1>
    <p>Check what changes in “studio” and “home”. Approve both previews to sync.</p>
  </article>
  <img class="review" alt="Bookmark sync preview" src="data:image/png;base64,${screenshot.toString("base64")}">
</main></body></html>`);
  await page.evaluate(async () => {
    await Promise.all(Array.from(document.images, (image) => image.decode()));
    const title = document.querySelector("h1");
    if (title.offsetHeight > 2 * Math.ceil(parseFloat(getComputedStyle(title).lineHeight)))
      throw Error("The cover title wrapped");
  });
  await page.locator("main").screenshot({ path: output });
}
