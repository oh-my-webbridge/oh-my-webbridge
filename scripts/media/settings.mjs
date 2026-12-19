import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { until } from "../../tests/fixtures/e2e-bridge.mjs";
import { handoff, filmReview } from "./handoff.mjs";
import { setTimeout as pause } from "node:timers/promises";

const site = "https://northline.test/";

export async function settings({ first, capture, root, output }) {
  const { call, toggle, page, worker } = first;
  async function open(task, path) {
    const url = site + path;
    const { tabId } = await call(task, "navigate", { newTab: true, url });
    await call(task, "wait", { selector: "h1" });
    return tabId;
  }
  async function approve(button, panel) {
    await page.locator("#approve-" + button).click();
    await page.locator(panel + " [role=status]").waitFor();
  }

  const order = await open("reading", "orders/spring?sort=title#fiction");
  const inbox = () => call("purchasing", "inbox", { cmd: "list" });
  await inbox();
  await page.locator("#inbox-tabs").click();
  await page.locator('[data-inbox-tab="' + order + '"]').click();
  await page.locator("#inbox-preview").click();
  await page.locator("#inbox-destination").selectOption("purchasing");
  await page.locator("#inbox-send:enabled").waitFor();
  await capture("inbox", page, "#inbox-review");
  await page.locator("#inbox-destination").selectOption("");
  const context = { page, output, root };
  await handoff(context);
  await page.locator("#inbox-tabs").waitFor();
  assert.equal((await inbox()).items.length, 1);

  await toggle("workspaces");
  const tabIds = [];
  for (const path of ["orders/spring", "checkout", "orders/spring"]) {
    tabIds.push(await open("friday", path));
  }
  const workspace = (session, args) => call(session, "workspace", args);
  const { previewId } = await workspace("friday", {
    cmd: "preview",
    name: "Spring catalogue",
    tabIds,
  });
  await approve("workspace", "#workspace-review");
  const { id, revision } = await workspace("friday", { cmd: "save", previewId });
  const { planId } = await workspace("monday", { cmd: "plan", id, revision });
  await page.locator("#approve-workspace").waitFor();
  await capture("workspace", page, "section:has(#workspace-review)");
  await filmReview(context, "workspace", "section:has(#workspace-review)", async () => {
    const repeated = page.locator("[data-workspace-repeat]").last();
    await repeated.hover();
    await pause(600);
    await repeated.click();
    await pause(950);
    await repeated.click();
    await pause(800);
    await approve("workspace", "#workspace-review");
  });
  assert.ok((await workspace("monday", { cmd: "restore", planId })).accepted);
  await until(
    async () => (await workspace("monday", { cmd: "status", planId })).state === "complete",
    "restore",
  );

  await toggle("taskTabs");
  const tabs = (args) => call("audiobooks", "tabs", args);
  const audio = [
    await open("audiobooks", "listen/glass-orchard"),
    await open("audiobooks", "listen/field-notes"),
    await open("audiobooks", "books/moon-garden"),
  ];
  await worker.evaluate((id) => chrome.tabs.update(id, { pinned: true }), audio[2]);
  const muted = await tabs({ cmd: "preview", operation: "mute", tabIds: audio, muted: true });
  await capture("tabs", page, "#task-tab-review");
  await approve("tabs", "#task-tab-review");
  const applied = await tabs({ cmd: "apply", previewId: muted.previewId });
  assert.deepEqual(
    applied.results.map((r) => r.state),
    ["confirmed", "confirmed", "skipped"],
  );
  assert.equal(applied.results[2].reason, "pinned");

  await toggle("pageWatch");
  const watch = (args) => call("restock", "watch", args);
  await open("restock", "books/moon-garden");
  const schedule = await watch({
    cmd: "preview",
    url: site + "books/moon-garden",
    selector: "#stock",
    ready: "h1",
    intervalMinutes: 30,
    retention: 2,
  });
  await capture("watch", page, "#watch-review");
  await approve("watch", "#watch-review");
  const added = await watch({ cmd: "add", previewId: schedule.previewId });
  await watch({ cmd: "remove", id: added.id });

  for (const key of ["bookmarks", "editBookmarks", "localFiles"]) await toggle(key);
  const source = join(root, "Downloads");
  const search = join(root, "Editions");
  const file = "Catalogue.pdf";
  await mkdir(source);
  const book = await page.context().newPage();
  for (const year of ["2024", "2026"]) {
    await mkdir(join(search, year), { recursive: true });
    const pages = Array.from(
      { length: 7 },
      (_, index) =>
        "<section><h1>Northline Books · " +
        year +
        "</h1><p>Spring catalogue · " +
        (index + 1) +
        "</p></section>",
    );
    await book.setContent(
      "<style>section + section { break-before: page }</style>" + pages.join(""),
    );
    await book.pdf({ path: join(search, year, file) });
  }
  await book.close();
  const folderId = await worker.evaluate(
    async (url) => {
      const bar = (await chrome.bookmarks.getTree())[0].children.find(
        (node) => !node.unmodifiable && !node.url,
      );
      const folder = await chrome.bookmarks.create({ parentId: bar.id, title: "Catalogues" });
      await chrome.bookmarks.create({ parentId: folder.id, title: "Spring catalogue", url });
      return folder.id;
    },
    pathToFileURL(join(source, file)).href + "#page=7",
  );
  const files = (args) => call("archive", "local_bookmarks", args);
  const { inspectionId } = await files({ cmd: "prepare", folderId });
  await page.locator("#file-source").fill(source);
  await page.locator("#file-search").fill(search);
  await page.locator("#file-grant").click();
  await page.locator("#file-ready").waitFor();
  const { items } = await files({ cmd: "inspect", inspectionId });
  assert.equal(items[0].candidates.length, 2);
  const edition = page.getByRole("radio", { name: /\/2026\/Catalogue\.pdf#page=7(?:\s|$)/u });
  await edition.click();
  await page.locator("#file-chosen").waitFor();
  assert(await edition.isChecked());
  const ids = await files({ cmd: "selection", inspectionId });
  await files({ ...ids, cmd: "preview" });
  await page.locator("#file-approve").scrollIntoViewIfNeeded();
  await capture("files", page, "#file-review");
  await page.locator("#file-approve").click();
  await page.locator("#file-approved").waitFor();
  const result = await files({ ...ids, cmd: "apply" });
  assert.equal(result.state, "address_verified");
  assert.equal(result.opened, false);
}
