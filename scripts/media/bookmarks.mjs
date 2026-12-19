import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { filmReview } from "./handoff.mjs";

export async function bookmarks({ first, second, capture, root, output }) {
  for (const profile of [first, second]) {
    await profile.toggle("bookmarks");
    await profile.toggle("editBookmarks");
    await profile.toggle("migration");
    await profile.toggle("syncBookmarks");
  }

  const seed = async (profile, extra) =>
    profile.worker.evaluate(async (entry) => {
      const root = (await chrome.bookmarks.getTree())[0].children.find(
        (node) => !node.unmodifiable && !node.url,
      );
      const folder = await chrome.bookmarks.create({ parentId: root.id, title: "Reading list" });
      for (const bookmark of [
        { title: "The Glass Orchard", url: "https://northline.test/listen/glass-orchard" },
        entry,
      ]) {
        await chrome.bookmarks.create({ parentId: folder.id, ...bookmark });
      }
      return folder.id;
    }, extra);

  const left = await seed(first, {
    title: "Field Notes",
    url: "https://northline.test/listen/field-notes",
  });
  const right = await seed(second, {
    title: "Moon Garden",
    url: "https://northline.test/books/moon-garden",
  });
  const session = "reading-list";
  const comparison = await first.call(session, "migration", {
    cmd: "compare",
    categories: ["bookmarks"],
    source: first.id,
    destination: second.id,
    folders: [{ from: left, to: right }],
  });

  await first.page.locator("#migration-review").waitFor({ state: "visible" });
  await capture("migration", first.page, "#migration-review");
  await first.page.locator("#approve-comparison:enabled").click();
  await first.page.locator("#comparison-ready").waitFor({ state: "visible" });
  await second.page.locator("#approve-comparison:enabled").click();
  await second.page.locator("#comparison-ready").waitFor({ state: "visible" });
  const report = await first.call(session, "migration", {
    cmd: "page",
    reportId: comparison.reportId,
  });
  assert.equal(report.coverage, "complete");
  await first.call(session, "migration", { cmd: "cancel", reportId: comparison.reportId });

  const preview = await first.call(session, "bookmarks", {
    cmd: "sync_preview",
    parentId: left,
    peerFolderId: right,
    peerProfile: second.id,
  });
  await first.page.locator("#approve-bookmarks").waitFor();
  await second.page.locator("#approve-bookmarks").waitFor();
  await capture("sync", first.page, "#bookmark-review", [first, second]);
  await first.page.locator("#approve-bookmarks").click();
  const page = second.page;
  await filmReview({ page, root, output }, "sync", "#bookmark-review", async () => {
    const previous = page.locator('#bookmark-review [data-slot="collapsible-trigger"]');
    await previous.click();
    await pause(950);
    await previous.click();
    await pause(1150);
    await page.locator("#approve-bookmarks").click({ delay: 120 });
    await page.locator("#bookmark-review [role=status]").waitFor();
  });
  for (const profile of [first, second]) {
    await profile.page.waitForFunction(async () => {
      const { bookmarkReview } = await chrome.storage.session.get("bookmarkReview");
      return bookmarkReview?.approved === true;
    });
  }
  const result = await first.call(session, "bookmarks", {
    cmd: "sync_apply",
    previewId: preview.previewId,
  });
  assert.equal(result.state, "complete");
}
