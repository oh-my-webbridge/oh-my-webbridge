import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const result = await build({
  entryPoints: ["extension/src/inbox.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { menuSelection, quote } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
);

const pageUrl = "https://example.org/paper?chapter=1#figure";
const tab = { id: 17, url: pageUrl, title: "Paper" };
const selection = { frameId: 0, pageUrl, selectionText: "Figure one" };

test("the main frame may repeat the page URL or omit frameUrl", () => {
  for (const click of [selection, { ...selection, frameUrl: pageUrl }]) {
    const { tabId, content } = menuSelection(click, tab);
    assert.equal(tabId, tab.id);
    assert.deepEqual(quote(content, false), {
      kind: "selection",
      source: "https://example.org/paper",
      text: "Figure one",
    });
    assert.equal(quote(content, true).source, pageUrl);
  }
});

test("a matching URL does not identify a top-level selection on its own", () => {
  for (const fields of [
    { frameId: 1, frameUrl: pageUrl },
    { frameId: undefined, frameUrl: pageUrl },
    { frameUrl: "https://example.org/frame" },
    { pageUrl: "https://example.org/old" },
    { editable: true },
  ]) {
    assert.throws(() => menuSelection({ ...selection, ...fields }, tab), {
      code: "item_unavailable",
    });
  }
});

test("a link keeps its label when provided and hides the target query by default", () => {
  const linkUrl = "https://example.org/table?sort=year#total";
  const { content } = menuSelection({ frameId: 0, pageUrl, linkUrl, linkText: "Table" }, tab);
  assert.deepEqual(quote(content, false), {
    kind: "link",
    title: "Table",
    source: "https://example.org/paper",
    url: "https://example.org/table",
  });
  assert.equal(quote(content, true).url, linkUrl);
  const label = menuSelection({ pageUrl, linkUrl, linkText: linkUrl }, tab).content;
  assert.equal(quote(label, false).title, "https://example.org/table");
  assert.equal(quote(label, true).title, linkUrl);
  const image = menuSelection({ pageUrl, srcUrl: linkUrl, linkText: "Table" }, tab);
  assert.equal(image.content.kind, "image");
  assert.equal(image.content.title, undefined);
});
