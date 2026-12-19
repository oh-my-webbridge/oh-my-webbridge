// Run pnpm media:features after pnpm build. Output goes to dist/media/features.
// Set CHROME_BIN to Chrome for Testing. Install jq and ffmpeg on PATH.
// Keep the test daemon's port free. Set CONTRIBUTOR_BIN to a build with
// contributor mode to include its CLI transcript.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtempDisposable, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { startDaemon, until } from "../../tests/fixtures/e2e-bridge.mjs";
import { bookmarks } from "./bookmarks.mjs";
import { settings } from "./settings.mjs";
import { contributor } from "./contributor.mjs";
import { terminal } from "./terminal.mjs";
import { releaseCover } from "./release.mjs";
import { fitWindow } from "./stage.mjs";
import { commands, profiles } from "./commands.mjs";

const run = promisify(execFile);
const fixtures = join(import.meta.dirname, "fixtures");
const output = resolve("dist/media/features");
const titles = new Map([
  ["/listen/glass-orchard", "The Glass Orchard"],
  ["/listen/field-notes", "Field Notes"],
  ["/books/moon-garden", "Moon Garden"],
]);

async function bookshop(route) {
  const { pathname } = new URL(route.request().url());
  if (pathname.endsWith("/site.css")) return route.fulfill({ path: join(fixtures, "site.css") });
  if (pathname === "/orders/spring" || pathname === "/checkout")
    return route.fulfill({
      path: join(fixtures, pathname === "/checkout" ? "book-checkout.html" : "book-order.html"),
    });
  const title = titles.get(pathname);
  if (!title) return route.fulfill({ status: 404, body: "Not found" });
  return route.fulfill({
    contentType: "text/html",
    body:
      "<!doctype html><title>" +
      title +
      "</title><h1>" +
      title +
      "</h1><main id=stock>Next shipment in April</main>",
  });
}

async function grantSources(root) {
  const extension = join(root, "extension");
  await cp(resolve("dist/extension"), extension, { recursive: true });
  const file = join(extension, "manifest.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  // Headless Chrome cannot display the optional permission prompt.
  for (const name of ["history", "readingList", "bookmarks"]) {
    assert(manifest.optional_permissions.includes(name));
    manifest.optional_permissions = manifest.optional_permissions.filter((p) => p !== name);
    manifest.permissions.push(name);
  }
  await writeFile(file, JSON.stringify(manifest));
  return extension;
}

async function pair({ daemon, extension, alias, contexts, cli }) {
  const profiles = async () => (await daemon.get("/profiles")).json();
  const existing = await profiles();
  const context = await chromium.launchPersistentContext("", {
    executablePath: process.env.CHROME_BIN,
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      "--lang=en-US",
      "--accept-lang=en-US",
      "--no-proxy-server",
      "--disable-gpu",
      "--hide-scrollbars",
      "--silent-debugger-extension-api",
      "--window-size=948,593",
      "--force-device-scale-factor=2",
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
    viewport: null,
    colorScheme: "light",
    locale: "en-US",
  });
  contexts.push(context);
  await fitWindow(context, { width: 948, height: 760 });
  context.setDefaultTimeout(8000);
  await context.route("http://northline.test/**", bookshop);
  await context.route("https://northline.test/**", bookshop);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(
    (token) =>
      chrome.storage.local.set({
        token,
        paused: false,
        checkForReleases: false,
        preferences: { activityLayer: false, language: "en" },
      }),
    daemon.token,
  );
  await until(
    async () =>
      (await daemon.status())?.browsers.filter((p) => p.connected && p.channel === "omw.v2")
        .length === contexts.length,
    "pair " + alias,
    30000,
  );
  const { id } = (await profiles()).find((p) => !existing.some((old) => old.id === p.id));
  await cli(["profiles", "rename", id, alias]);
  const page = await context.newPage();
  await page.goto(new URL("app.html#settings", worker.url()).href);
  const toggle = async (key) => {
    const control = page.locator('[role="switch"][data-access="' + key + '"]');
    if ((await control.getAttribute("aria-checked")) !== "true") await control.click();
    await until(async () => (await control.getAttribute("aria-checked")) === "true", key);
  };
  const call = async (session, action, args) => {
    const reply = await daemon.command({ session, action, args, profile: id });
    if (reply.error) throw Error(session + "/" + action + ": " + JSON.stringify(reply.error));
    return reply.result;
  };
  return { page, worker, id, alias, toggle, call };
}

export async function recordFeatures(start = startDaemon) {
  if (!process.env.CHROME_BIN) throw Error("Set CHROME_BIN to Chrome for Testing");
  await mkdir(output, { recursive: true });
  await using work = await mkdtempDisposable(join(output, "run-"));
  const root = await realpath(work.path);
  const home = join(root, "home");
  const cli = async (args) =>
    (
      await run(resolve("dist/omw"), args, { env: { ...process.env, OMW_HOME: home } })
    ).stdout.trim();
  const extension = await grantSources(root);
  const contexts = [];
  const daemon = await start(home);
  try {
    const first = await pair({ daemon, extension, alias: "studio", contexts, cli });
    const sheet = await contexts[0].newPage();
    const image = (name) => join(output, name + ".png");
    const readPanel = async (page, selector) => {
      const panel = page.locator(selector);
      await panel.waitFor();
      await page.waitForFunction((selector) => {
        const section = document.querySelector(selector);
        const mark = section?.querySelector("header img");
        return (
          mark?.naturalWidth &&
          getComputedStyle(mark).opacity === "1" &&
          getComputedStyle(section).opacity === "1" &&
          section.getAnimations({ subtree: true }).length === 0
        );
      }, selector);
      const profiles = await (await daemon.get("/profiles")).json();
      await panel.evaluate(
        (node, { dir, ids }) => {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const text = walker.currentNode;
            if (text.data.includes(dir)) text.data = text.data.replaceAll(dir, "…");
            for (const id of ids) {
              if (text.data.includes(id))
                text.data = text.data.replaceAll(id, id.slice(0, 4) + "…" + id.slice(-4));
            }
          }
          for (const input of node.querySelectorAll("input")) {
            if (input.value.includes(dir)) throw Error("Local directory in capture");
          }
        },
        { dir: root, ids: profiles.map((profile) => profile.id) },
      );
      // Shortening fixture paths changes the height of the narrow file review.
      await panel.evaluate((node) => {
        node.scrollIntoView({ block: "center", behavior: "instant" });
        const { left, top, width, bottom } = node.getBoundingClientRect();
        if (
          Math.floor(bottom) > innerHeight ||
          !node.contains(document.elementFromPoint(left + width / 2, top + 12))
        )
          throw Error(`Review outside the viewport (${top} to ${bottom} of ${innerHeight})`);
      });
      assert(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth));
      assert.equal(await page.locator("h1").count(), 1);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      return await panel.screenshot({ animations: "disabled" });
    };
    const capture = async (name, page, selector, pair) => {
      const windows = [];
      for (const current of pair ?? [{ page }]) {
        const screenshot = await readPanel(current.page, selector);
        windows.push({ screenshot, title: current.alias });
      }
      await terminal({ page: sheet, output: image(name), windows });
      if (name === "sync") await releaseCover(sheet, windows[0].screenshot, image("cover"));
      // A second view reads the same pending request without resizing the filmed window.
      const narrow = await page.context().newPage();
      try {
        await narrow.setViewportSize({ width: 390, height: 960 });
        await narrow.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        await narrow.goto(page.url());
        await narrow.locator("html.dark").waitFor();
        await writeFile(image(name + "-narrow"), await readPanel(narrow, selector));
      } finally {
        await narrow.close();
      }
      console.log(name);
    };
    // Record the contributor commands with the requested CLI build.
    if (process.env.CONTRIBUTOR_BIN) {
      const contributorHome = join(root, "contributor");
      await mkdir(contributorHome);
      await terminal({
        page: sheet,
        entries: await contributor(contributorHome, process.env.CONTRIBUTOR_BIN),
        output: image("contributor"),
      });
    }
    await settings({ first, capture, root, output });
    const render = (name, options) => terminal({ page: sheet, output: image(name), ...options });
    await commands({ first, cli, render });
    const second = await pair({ daemon, extension, alias: "home", contexts, cli });
    await profiles({ first, second, cli, render });
    await bookmarks({ first, second, capture, root, output });
  } finally {
    try {
      await Promise.all(contexts.map((context) => context.close()));
    } finally {
      await daemon.stop();
    }
  }
}
if (import.meta.main) await recordFeatures();
