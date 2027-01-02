import { replaceSource } from "fumadocs-core/mdx-plugins/stringifier";
import type { Root } from "mdast";
import type { VFile } from "vfile";
import { visit } from "unist-util-visit";
import chrome from "../../extension/manifest.json" with { type: "json" };
import firefox from "../../extension/manifest.firefox.json" with { type: "json" };

export const chromiumRequirement = `Chromium ${chrome.minimum_chrome_version}+`;

export const stores = new Map<string, { browser: "chrome" | "firefox"; requirement: string }>([
  [
    "https://chromewebstore.google.com/detail/gfhmonnkmdapbocacedanaplhgkofebi",
    { browser: "chrome", requirement: `Chrome ${chrome.minimum_chrome_version}+` },
  ],
  [
    "https://addons.mozilla.org/firefox/addon/oh-my-webbridge/",
    {
      browser: "firefox",
      requirement: `Firefox ${firefox.browser_specific_settings.gecko.strict_min_version.replace(/\.0$/u, "")}+`,
    },
  ],
]);

/** Keep the minimum browser versions in the exported Markdown links too. */
export function remarkStoreRequirements() {
  return (tree: Root, file: VFile) => {
    visit(tree, "mdxJsxTextElement", (node) => {
      if (node.name === "ChromiumRequirement")
        replaceSource(file, node, chromiumRequirement, "markdown");
    });
    visit(tree, "link", (link) => {
      const store = stores.get(link.url);
      if (store)
        replaceSource(
          file,
          link,
          (source) => `[${source.inner(link)}](${link.url}) (${store.requirement})`,
        );
    });
  };
}
