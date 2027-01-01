import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { format, matchLanguage } from "../extension/src/i18n.ts";
import { firefoxAddonId, startFirefox } from "../scripts/firefox-bidi.mjs";
import { startDaemon, startSite, until } from "./fixtures/e2e-bridge.mjs";

const chromeBin = process.env.CHROME_BIN;

const launch = (dir, extension = resolve("dist/extension")) =>
  chromium.launchPersistentContext(dir, {
    downloadsPath: join(dir, "test-downloads"),
    executablePath: chromeBin,
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      "--no-sandbox",
      "--no-proxy-server",
      ...(process.platform === "darwin" ? ["--disable-gpu"] : []),
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  });

test(
  "Pair v1 verifies a launch link in each browser before connecting",
  { skip: !chromeBin || !process.env.FIREFOX_BIN, timeout: 120000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "omw-e2e-pair-"));
    const home = join(dir, "home");
    const cleanup = [() => rm(dir, { recursive: true, force: true })];
    t.after(async () => {
      for (const step of cleanup.reverse()) await step();
    });
    const daemon = await startDaemon(home);
    cleanup.push(() => daemon.stop());
    const post = async (path, body) => {
      const res = await fetch("http://127.0.0.1:17373" + path, {
        method: "POST",
        headers: daemon.headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(res.status, 200, path);
      return res.json();
    };
    const state = async () => (await daemon.get("/pairing")).json();
    const verify = async (browser, sid, evaluate, retrySave = false) => {
      const candidate = await until(async () => {
        const current = await state();
        if (current.sid !== sid || current.state !== "proposed") return false;
        assert.equal(current.proposals.length, 1);
        return current.proposals[0];
      }, browser + " pairing request");
      assert.equal(candidate.browser, browser);
      assert.equal(candidate.origin, await evaluate("location.origin"));
      assert.match(candidate.sas, /^\d{3} \d{3}$/u);
      await until(
        () => evaluate(`document.body.innerText.includes(${JSON.stringify(candidate.sas)})`),
        browser + " matching verification code",
      );
      const decision = { sid, proposal_id: candidate.id };
      if (retrySave) {
        const unavailable = join(dir, "unavailable");
        await rename(home, unavailable);
        try {
          await post("/pairing/approve", decision);
          await page.getByText(format(language, "pairSaveFailed")).waitFor({ timeout: 5000 });
          assert.equal(await page.getByText(format(language, "pairDiscoverBody")).count(), 0);
          const pending = await state();
          assert.equal(pending.state, "approved");
          assert.equal(pending.proposals[0].id, candidate.id);
        } finally {
          await rename(unavailable, home);
        }
        let extraProposals = 0;
        const countProposals = (request) => {
          if (request.url().endsWith("/pair/v1/propose")) extraProposals++;
        };
        page.on("request", countProposals);
        for (const duringRetry of [false, true]) {
          // Start just after a successful ping so the claim runs before the next poll.
          if (duringRetry) await page.waitForResponse("**/ping", { timeout: 5000 });
          await context.setOffline(true);
          try {
            if (duringRetry) {
              await Promise.all([
                page.waitForEvent("requestfailed", {
                  predicate: (request) => request.url().endsWith("/pair/v1/claim"),
                  timeout: 5000,
                }),
                button("pairRetrySave").click({ timeout: 5000 }),
              ]);
            }
            await page.getByText(format(language, "waitingDaemon")).waitFor({ timeout: 10000 });
            await button("pairRetrySave").waitFor({ state: "detached", timeout: 5000 });
          } finally {
            await context.setOffline(false);
          }
          await button("pairRetrySave").waitFor({ timeout: 10000 });
          const resumed = await state();
          assert.equal(resumed.state, "approved");
          assert.equal(resumed.sid, sid);
          assert.equal(resumed.proposals.length, 1);
          assert.equal(resumed.proposals[0].id, candidate.id);
          assert.equal(extraProposals, 0);
        }
        page.off("request", countProposals);
        await button("pairRetrySave").click({ timeout: 5000 });
      } else {
        await post("/pairing/approve", decision);
      }
      await until(async () => (await state()).state === "paired", browser + " signed claim");
      await until(
        async () =>
          (await daemon.status()).browsers.some(
            (b) => b.browser === browser && b.connected && b.channel === "omw.v2",
          ),
        browser + " encrypted connection",
        35000,
      );
      await until(
        async () =>
          (await evaluate(
            'chrome.storage.session.get("connection").then(r => r.connection?.state === "connected" && r.connection.channel?.extensionKey)',
          )) === candidate.key_fingerprint,
        browser + " connected with the approved key",
      );
    };

    const context = await launch(join(dir, "chrome"));
    cleanup.push(() => context.close());
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const chromePair = await post("/pairing");
    await worker.evaluate((url) => chrome.tabs.create({ url }), chromePair.launch_url);
    const page = await until(
      () => context.pages().find((p) => p.url().endsWith("#setup?sid=" + chromePair.sid)),
      "Chrome launch link opens extension setup",
    );
    const language = matchLanguage(await worker.evaluate(() => chrome.i18n.getUILanguage()));
    const button = (key) => page.getByRole("button", { name: format(language, key), exact: true });
    await verify("chrome", chromePair.sid, (expr) => page.evaluate(expr), true);
    await page.getByText(format(language, "setupDone")).waitFor();
    await page.goto(new URL("app.html#settings", worker.url()).href);
    await button("rePairAction").click();
    const again = await post("/pairing");
    await button("pairV1Start").click({ timeout: 10000 });
    const declined = await until(
      async () => (await state()).proposals?.[0],
      "another Chrome request",
    );
    await post("/pairing/approve", { sid: again.sid, proposal_id: declined.id, reject: true });
    await page.getByText(format(language, "pairEnded")).waitFor({ timeout: 5000 });
    await button("pairV1Start").click();
    await button("pairV1UseManual").click();
    const retry = await state();
    assert.equal(retry.proposals.length, 1);
    await button("pairV1UseAuto").click();
    await verify("chrome", again.sid, (expr) => page.evaluate(expr), true);
    await page.getByText(format(language, "setupDone")).waitFor();

    const firefox = await startFirefox({ dir });
    cleanup.push(() => firefox.close());
    assert.equal(
      await firefox.installExtension({ type: "path", path: resolve("dist/extension-firefox") }),
      firefoxAddonId,
    );
    const popup = await firefox.openExtensionPage("popup.html");
    const fxPair = await post("/pairing");
    await firefox.evaluate(
      popup,
      `chrome.tabs.create({url:${JSON.stringify(fxPair.launch_url)}}).then(() => true)`,
    );
    const fxPage = await until(async () => {
      const { contexts } = await firefox.send("browsingContext.getTree", { maxDepth: 0 });
      return contexts.find((p) => p.url.endsWith("#setup?sid=" + fxPair.sid))?.context;
    }, "Firefox launch link opens extension setup");
    await verify("firefox", fxPair.sid, (expr) => firefox.evaluate(fxPage, expr));
  },
);

test(
  "one daemon routes sessions between Chrome and Firefox",
  // Scheduled visits alone span about two minutes of real browser alarms.
  // Leave time for the file, migration and restart cases on shared runners.
  { skip: !chromeBin || !process.env.FIREFOX_BIN, timeout: 360000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "omw-e2e-dual-"));
    // Cleanup runs in reverse order: browsers, daemon, site, then the directory.
    const cleanup = [() => rm(dir, { recursive: true, force: true })];
    t.after(async () => {
      for (const step of cleanup.reverse()) await step();
    });
    const site = await startSite();
    cleanup.push(() => site.close());
    const daemon = await startDaemon(join(dir, "home"));
    cleanup.push(async () => {
      await daemon.stop();
      await mkdir("dist/qa", { recursive: true });
      await writeFile("dist/qa/dual-e2e-daemon.log", daemon.logs());
    });

    const firefox = await startFirefox({ dir });
    cleanup.push(async () => {
      t.diagnostic(`Firefox close: ${await firefox.close()}`);
      await mkdir("dist/qa", { recursive: true });
      await writeFile("dist/qa/dual-e2e-firefox.log", firefox.output());
    });
    assert.equal(
      await firefox.installExtension({ type: "path", path: resolve("dist/extension-firefox") }),
      firefoxAddonId,
    );
    const popup = await firefox.openExtensionPage("popup.html");
    const pauseFirefox = (paused) =>
      firefox.evaluate(
        popup,
        `chrome.storage.local.set(${JSON.stringify({ token: daemon.token, paused })})`,
      );

    const profile = join(dir, "chrome");
    const cli = async (...args) => {
      const { stdout } = await promisify(execFile)(resolve("dist/omw"), args, {
        env: { ...process.env, OMW_HOME: join(dir, "home") },
      });
      return JSON.parse(stdout);
    };
    // Headless Chrome cannot confirm the native optional permission prompt.
    // Grant access in a disposable copy. Each OMW source still starts disabled.
    const granted = join(dir, "test-extension");
    await cp(resolve("dist/extension"), granted, { recursive: true });
    const manifestFile = join(granted, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
    for (const name of ["history", "readingList", "bookmarks"]) {
      assert.ok(manifest.optional_permissions.includes(name));
      manifest.optional_permissions = manifest.optional_permissions.filter((p) => p !== name);
      manifest.permissions.push(name);
    }
    await writeFile(manifestFile, JSON.stringify(manifest));
    const context = await launch(profile, granted);
    cleanup.push(async () => {
      await Promise.race([
        context.close().catch((error) => t.diagnostic(`close test Chrome: ${String(error)}`)),
        delay(5000, undefined, { ref: false }),
      ]);
      // Only processes of this disposable profile are killed if close stalled.
      const { stdout } = await promisify(execFile)("ps", ["-ax", "-o", "pid=,command="]);
      for (const line of stdout.split("\n"))
        if (line.includes(`--user-data-dir=${profile}`)) {
          const pid = Number(line.trim().match(/^\d+/u)?.[0]);
          try {
            process.kill(pid, "SIGKILL");
          } catch (error) {
            if (error.code !== "ESRCH") throw error;
          }
        }
    });
    await context.pages()[0].bringToFront();
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const pauseChrome = (paused) =>
      worker.evaluate((settings) => chrome.storage.local.set(settings), {
        token: daemon.token,
        paused,
      });

    // The saved token connects unencrypted once, then each extension enrolls
    // a channel key and reconnects encrypted; only those connections count.
    const connected = async () =>
      ((await daemon.status())?.browsers ?? [])
        .filter((b) => b.connected && b.channel === "omw.v2")
        .map((b) => b.browser)
        .sort();
    const browsersAre = (expected, label) =>
      until(
        async () => JSON.stringify(await connected()) === JSON.stringify(expected),
        `${label}: ${JSON.stringify(expected)}`,
        70000,
      );
    await Promise.all([pauseChrome(false), pauseFirefox(false)]);
    await browsersAre(["chrome", "firefox"], "both extensions connected");

    const command = (session, action, args = {}, browser) =>
      daemon.command({ session, action, args, browser, timeoutMs: 30000 });
    const call = async (session, action, args = {}, browser) => {
      const reply = await command(session, action, args, browser);
      assert.equal(reply.status, 200, `${session}/${action}: ${JSON.stringify(reply)}`);
      return reply.result;
    };
    // Which browser shows a URL: Chrome pages through Playwright, Firefox
    // top-level browsing contexts through BiDi.
    const inChrome = (url) => context.pages().some((page) => page.url() === url);
    const inFirefox = async (url) =>
      (await firefox.send("browsingContext.getTree", { maxDepth: 0 })).contexts.some(
        (c) => c.url === url,
      );
    const opensIn = async (url, browser) => {
      await until(
        async () => (browser === "chrome" ? inChrome(url) : await inFirefox(url)),
        `${url} in ${browser}`,
      );
      assert.equal(browser === "chrome" ? await inFirefox(url) : inChrome(url), false, url);
    };
    // On a failure, the daemon state, both extensions' connections and tabs,
    // and Firefox's frames are saved beside the logs. The Chrome extension has
    // no webNavigation permission, so its frames are not listed.
    const saveState = async (failed) => {
      const chromeState = await worker.evaluate(async () => ({
        connection: await chrome.storage.session.get("connection"),
        tabs: (await chrome.tabs.query({})).map(({ id, url, status, discarded, groupId }) => ({
          id,
          url,
          status,
          discarded,
          groupId,
        })),
      }));
      await mkdir("dist/qa", { recursive: true });
      await writeFile(
        "dist/qa/dual-e2e-state.json",
        JSON.stringify(
          {
            failed,
            daemon: await daemon.status(),
            firefox: await firefox.extensionState(popup),
            chrome: chromeState,
          },
          null,
          2,
        ) + "\n",
      );
    };
    const step = async (name, run) => {
      let failure;
      await t.test(name, () =>
        run().catch((error) => {
          failure = error;
          throw error;
        }),
      );
      if (failure) {
        await saveState(name);
        throw failure;
      }
    };

    await step("status lists both browsers", async () => {
      const status = await daemon.status();
      assert.equal(status.extension_connected, true);
      assert.deepEqual(status.browsers.map((b) => b.browser).sort(), ["chrome", "firefox"]);
      assert.equal(
        status.browsers.find((b) => b.browser === "firefox").browserVersion,
        firefox.version,
      );
    });

    await step("discover both workers before choosing a session", async () => {
      const tabsBefore = [
        context.pages().length,
        (await firefox.send("browsingContext.getTree", { maxDepth: 0 })).contexts.length,
      ];
      for (const browser of ["chrome", "firefox"]) {
        const query = async (args = {}) => {
          const reply = await daemon.command({ browser, action: "capabilities", args });
          assert.equal(reply.status, 200, JSON.stringify(reply.error));
          assert.equal(reply.result.browser, browser);
          return reply.result;
        };
        const { actions } = await query();
        const evaluation = await query({ action: "evaluate" });
        assert.deepEqual(evaluation.args.required, ["code"]);
        assert.equal(actions.find((row) => row.action === "evaluate").state, evaluation.state);
        assert.equal(evaluation.batch, true);
        const wait = await query({ action: "wait" });
        assert.equal(wait.state, "available");
        assert.deepEqual(wait.permissions, []);
        if (browser === "firefox") {
          assert.deepEqual(wait.argumentPermissions.expression, {
            state: evaluation.state,
            permissions: ["userScripts"],
          });
        } else {
          assert.equal(Object.hasOwn(wait, "argumentPermissions"), false);
        }
        assert.equal((await query({ action: "screenshot" })).batch, false);
        assert.equal(
          (await query({ action: "cdp" })).state,
          browser === "chrome" ? "available" : "unsupported",
        );
        assert.equal((await query({ action: "missing_action" })).state, "unsupported");
        assert.equal((await query({ action: "close_tab" })).scope, "owned_tab");
        assert.equal((await query({ action: "navigate" })).args.required, undefined);
        const network = await query({ action: "network" });
        assert.deepEqual(
          network.subcommands.find((s) => s.cmd === "start").permissions,
          browser === "firefox" ? ["<all_urls>"] : [],
        );
        if (browser === "chrome") {
          assert.equal(
            (await query({ action: "upload" })).state,
            (await worker.evaluate(() => chrome.extension.isAllowedFileSchemeAccess()))
              ? "available"
              : "needs_permission",
          );
        }
        assert.equal(
          (await daemon.command({ browser, action: "capabilities", args: { action: "" } })).error
            .code,
          "invalid_args",
        );
        const { stdout } = await promisify(execFile)(
          resolve("dist/omw"),
          ["capabilities", "--browser", browser, "evaluate"],
          { env: { ...process.env, OMW_HOME: join(dir, "home") } },
        );
        assert.deepEqual(JSON.parse(stdout).result, evaluation);
        if (browser === "firefox") {
          assert.deepEqual(evaluation.permissions, ["userScripts"]);
          assert.equal(Object.hasOwn(evaluation.args.properties, "contextId"), false);
          assert.equal(
            (await query({ action: "history" })).args.properties.cmd.enum.includes("list"),
            false,
          );
        }
      }
      assert.deepEqual(
        [
          context.pages().length,
          (await firefox.send("browsingContext.getTree", { maxDepth: 0 })).contexts.length,
        ],
        tabsBefore,
      );
    });

    await step("batch rejects discovery before opening a tab", async () => {
      for (const browser of ["chrome", "firefox"]) {
        const session = "batch-" + browser;
        const result = await command(
          session,
          "batch",
          { steps: [{ action: "navigate", args: { url: site.url } }, { action: "capabilities" }] },
          browser,
        );
        assert.equal(result.error.code, "invalid_args");
        assert.equal(inChrome(site.url), false);
        assert.equal(await inFirefox(site.url), false);
        await call(session, "close_session", {}, browser);
      }
    });

    await step("an explicit browser binds the session to it", async () => {
      await call("fx", "navigate", { url: `${site.url}?fx=1` }, "firefox");
      await opensIn(`${site.url}?fx=1`, "firefox");
      await call("cr", "navigate", { url: `${site.url}?cr=1` }, "chrome");
      await opensIn(`${site.url}?cr=1`, "chrome");
      // Later commands without a browser follow the binding.
      await call("fx", "navigate", { url: `${site.url}?fx=2` });
      await opensIn(`${site.url}?fx=2`, "firefox");
      assert.equal((await call("fx", "list_tabs")).tabs.length, 1);
    });

    await step("a session without a browser uses Chrome while both are connected", async () => {
      await call("default", "navigate", { url: `${site.url}?default=1` });
      await opensIn(`${site.url}?default=1`, "chrome");
    });

    await step("a bound session rejects the other browser with HTTP 409", async () => {
      const reply = await command("fx", "list_tabs", {}, "chrome");
      assert.equal(reply.status, 409, JSON.stringify(reply));
      assert.equal(reply.error.code, "session_browser");
      // The binding is unchanged.
      assert.equal((await call("fx", "list_tabs", {}, "firefox")).tabs.length, 1);
    });

    await step("close_session releases the binding", async () => {
      await call("fx", "close_session");
      await call("fx", "navigate", { url: `${site.url}?fx=chrome` }, "chrome");
      await opensIn(`${site.url}?fx=chrome`, "chrome");
      await call("fx", "close_session");
    });

    await step("an offline browser returns browser_offline", async () => {
      await call("fx-bound", "navigate", { url: `${site.url}?bound=1` }, "firefox");
      await pauseFirefox(true);
      await browsersAre(["chrome"], "Firefox paused");
      for (const [session, browser] of [
        ["fx-new", "firefox"],
        ["fx-bound", undefined],
      ]) {
        const reply = await command(session, "list_tabs", {}, browser);
        assert.equal(reply.error?.code, "browser_offline", JSON.stringify(reply));
        assert.match(reply.error.message, /firefox/iu);
      }
      // Chrome keeps working, and a new session without a browser uses it.
      await call("solo-chrome", "navigate", { url: `${site.url}?solo=chrome` });
      await opensIn(`${site.url}?solo=chrome`, "chrome");
      await call("solo-chrome", "close_session");

      await pauseFirefox(false);
      await pauseChrome(true);
      await browsersAre(["firefox"], "Chrome paused");
      const reply = await command("cr", "list_tabs");
      assert.equal(reply.error?.code, "browser_offline", JSON.stringify(reply));
      assert.match(reply.error.message, /chrome/iu);
      await call("solo-firefox", "navigate", { url: `${site.url}?solo=firefox` });
      await opensIn(`${site.url}?solo=firefox`, "firefox");
      // The session bound before Firefox went offline still reaches its tab.
      assert.equal((await call("fx-bound", "list_tabs")).tabs.length, 1);

      await pauseChrome(false);
      await browsersAre(["chrome", "firefox"], "both extensions reconnected");
      for (const session of ["solo-firefox", "fx-bound", "cr", "default"])
        await call(session, "close_session");
    });

    await step("closing a task retires its generation in both workers", async () => {
      const generations = async (browser) =>
        browser === "chrome"
          ? worker.evaluate(
              async () =>
                (await chrome.storage.session.get("sessions")).sessions?.reuse?.generation,
            )
          : firefox.evaluate(
              popup,
              'chrome.storage.session.get("sessions").then(s=>s.sessions?.reuse?.generation)',
            );
      for (const browser of ["chrome", "firefox"]) {
        await call("reuse", "list_tabs", {}, browser);
        const first = await generations(browser);
        assert.match(first, /^[A-Z2-7]{26}$/u);
        await call("reuse", "close_session");
        await call("reuse", "list_tabs", {}, browser);
        assert.notEqual(await generations(browser), first);
        await call("reuse", "close_session");
      }
    });

    const openLibrarySettings = async () => {
      const settings = await context.newPage();
      await settings.goto(new URL("app.html#approvals", worker.url()).href);
      const fxSettings = await firefox.openExtensionPage("app.html#approvals");
      const toggle = async (browser, grant, enabled) => {
        const selector = '[role="switch"][data-access="' + grant + '"]';
        if (browser === "chrome") {
          await settings.locator('[data-settings-tab="permissions"]').click({ timeout: 5000 });
          await settings.locator(selector).click({ timeout: 5000 });
          await until(
            async () =>
              (await settings.locator(selector).getAttribute("aria-checked")) === String(enabled),
            "Chrome " + grant,
          );
          await settings.locator('[data-settings-tab="approvals"]').click({ timeout: 5000 });
        } else {
          await firefox.click(fxSettings, '[data-settings-tab="permissions"]');
          await until(
            () =>
              firefox.evaluate(
                fxSettings,
                `document.querySelector('${selector}')?.getAttribute("aria-checked")==="${!enabled}"`,
              ),
            "Firefox control " + grant,
          );
          await firefox.click(fxSettings, selector);
          await until(
            () =>
              firefox.evaluate(
                fxSettings,
                `document.querySelector('${selector}')?.getAttribute("aria-checked")==="${enabled}"`,
              ),
            "Firefox " + grant,
          );
          await firefox.click(fxSettings, '[data-settings-tab="approvals"]');
        }
      };
      return { settings, fxSettings, toggle };
    };
    const { settings, fxSettings, toggle } = await openLibrarySettings();
    const guide = site.url + "guide";
    await step("search limits results to granted sources and the current generation", async () => {
      for (const browser of ["chrome", "firefox"]) {
        const args = { query: "orchard", sources: ["tabs", "history", "reading_list"], limit: 1 };
        const session = "finder-" + browser;
        const disabled = await command(session, "search", args, browser);
        assert.equal(disabled.error?.code, "search_unavailable", JSON.stringify(disabled));
        await toggle(browser, "tabs", true);
        for (const suffix of ["a", "b", "a"])
          await call(
            session,
            "navigate",
            { url: site.url + "?orchard=1#" + suffix, newTab: true },
            browser,
          );
        const before = await call(session, "list_tabs");
        const page = await call(session, "search", args);
        assert.equal(page.sources.tabs, "complete");
        assert.equal(page.sources.history, "disabled");
        assert.equal(page.sources.reading_list, browser === "chrome" ? "disabled" : "unsupported");
        assert.equal(page.partial, true);
        assert.equal(page.items[0].shortened, true);
        assert.equal(JSON.stringify(page).includes("orchard"), false);
        assert.ok(page.nextCursor);
        const next = { ...args, cursor: page.nextCursor };
        const last = await call(session, "search", next);
        assert.equal(last.nextCursor, null);
        assert.equal(page.items[0].url, last.items[0].url);
        assert.equal(page.items[0].matches.length + last.items[0].matches.length, 3);
        const selected = { source: "tabs", searchRef: page.items[0].matches[0].id };
        assert.deepEqual(
          (await call(session, "search_detail", selected)).matches[0],
          page.items[0].matches[0],
        );
        assert.equal(
          (await command(session, "search", { ...next, query: "other" })).error.code,
          "stale_cursor",
        );
        assert.deepEqual(await call(session, "list_tabs"), before);
        await toggle(browser, "tabs", false);
        assert.equal((await command(session, "search", next)).error.code, "stale_cursor");
        assert.equal(
          (await command(session, "search_detail", selected)).error.code,
          "stale_result",
        );
        await toggle(browser, "tabs", true);
        const fresh = await call(session, "search", args);
        await call(session, "close_session");
        assert.equal(
          (await command(session, "search", { ...args, cursor: fresh.nextCursor }, browser)).error
            .code,
          "stale_cursor",
        );
        await call(session, "close_session");
        await toggle(browser, "tabs", false);
      }
      for (const source of ["history", "reading_list"]) await toggle("chrome", source, true);
      const chapter = site.url + "chapter";
      const visitStart = new Date(Date.now() - 1000).toISOString();
      await worker.evaluate(async (url) => {
        await chrome.history.addUrl({ url });
        await chrome.readingList.addEntry({ url, title: "Chapter", hasBeenRead: false });
      }, chapter);
      const end = new Date(Date.now() + 1).toISOString();
      await until(() => Date.now() > Date.parse(end), "next visit after the interval");
      await worker.evaluate((url) => chrome.history.addUrl({ url }), chapter);
      const visits = await worker.evaluate((url) => chrome.history.getVisits({ url }), chapter);
      assert.ok(visits.some((v) => v.visitTime > Date.parse(end)));
      const firstVisit = await call(
        "chapters",
        "search",
        { query: "chapter", sources: ["history"], start: visitStart, end },
        "chrome",
      );
      assert.deepEqual(
        firstVisit.items.map((item) => item.url),
        [chapter],
      );
      const grouped = await call("chapters", "search", {
        query: "chapter",
        sources: ["history", "reading_list"],
      });
      assert.equal(grouped.items.length, 1);
      const matches = grouped.items[0].matches;
      assert.deepEqual(matches.map((m) => m.source).sort(), ["history", "reading_list"]);
      assert.equal(matches.find((m) => m.source === "reading_list").read, false);
      await worker.evaluate(() =>
        chrome.storage.local.remove(["access.history", "access.reading_list"]),
      );
      assert.equal(
        (
          await command("chapters", "search_detail", {
            source: "history",
            searchRef: firstVisit.items[0].matches[0].id,
          })
        ).error.code,
        "stale_result",
      );
      await call("chapters", "close_session");
      for (const source of ["history", "bookmarks", "suggestions"])
        await toggle("firefox", source, true);
      const saved = site.url + "saved";
      await firefox.evaluate(
        fxSettings,
        `(async()=>{
        await browser.bookmarks.create({url:${JSON.stringify(saved)},title:"Orchard handbook"});
        const noon=new Date();
        noon.setHours(12,0,0,0);
        for(let i=1;i<=7;i++){
          noon.setDate(noon.getDate()-1);
          const visitTime=noon.getTime();
          await browser.history.addUrl({url:${JSON.stringify(saved)},visitTime});
          if(i<7)await browser.history.addUrl({url:${JSON.stringify(guide)},visitTime});
          if(i===1)for(let j=0;j<80;j++)await browser.history.addUrl({url:${JSON.stringify(site.url + "dashboard")},visitTime:visitTime+j*1000});
        }
      })()`,
      );
      const books = await call(
        "suggest",
        "search",
        { query: "orchard", sources: ["bookmarks"] },
        "firefox",
      );
      assert.equal(books.items[0].url, saved);
      const daysAgo = (days, hour = 0) => {
        const date = new Date();
        date.setHours(hour, 0, 0, 0);
        date.setDate(date.getDate() - days);
        return date.toISOString();
      };
      const period = {
        query: "guide",
        sources: ["history"],
        start: daysAgo(6),
        end: daysAgo(4),
      };
      const visit = await call("suggest", "search", period);
      assert.equal(visit.sources.history, "complete");
      assert.deepEqual(
        visit.items.map((item) => item.url),
        [guide],
      );
      const earlier = await call("suggest", "search", {
        ...period,
        start: daysAgo(9),
        end: daysAgo(6, 12),
      });
      assert.deepEqual(earlier.items, []);
      const prefs = { days: 7, minDays: 3, limit: 10 };
      const suggestions = await call("suggest", "bookmark_suggestions", prefs);
      const excluded = await call("suggest", "bookmark_suggestions", {
        ...prefs,
        excludeHosts: [new URL(guide).hostname],
      });
      assert.deepEqual(excluded.items, []);
      assert.deepEqual(
        suggestions.items.map((row) => [row.url, row.days]),
        [[guide, 6]],
      );
      await firefox.evaluate(
        fxSettings,
        `browser.bookmarks.create({url:${JSON.stringify(guide)},title:"Bookmarked guide"})`,
      );
      assert.deepEqual((await call("suggest", "bookmark_suggestions", prefs)).items, []);
      await call("suggest", "close_session");
    });
    const clients = {};
    await step("bookmark edits check the selected folder and final order", async () => {
      for (const browser of ["firefox", "chrome"]) {
        const library = "library-" + browser;
        const read = (args) => call(library, "bookmarks", args, browser);
        const invoke = (args) => command(library, "bookmarks", args, browser);
        if (browser === "chrome") {
          assert.equal((await invoke({ cmd: "roots" })).error.code, "needs_permission");
          await toggle(browser, "bookmarks", true);
        }
        const { items: roots } = await read({ cmd: "roots" });
        assert.ok(roots.length);
        const parentId = roots.find((node) => node.kind === "folder" && !node.managed).id;
        const proposal = {
          cmd: "preview",
          edits: [{ op: "create", parentId, title: "Orchard shelf" }],
        };
        assert.equal((await invoke(proposal)).error.code, "needs_permission");
        await toggle(browser, "editBookmarks", true);
        const approve = async () => {
          if (browser === "firefox") {
            await until(
              () => firefox.evaluate(fxSettings, '!!document.querySelector("#approve-bookmarks")'),
              "Firefox bookmark review",
            );
            await firefox.click(fxSettings, "#approve-bookmarks");
            await until(
              () =>
                firefox.evaluate(
                  fxSettings,
                  'chrome.storage.session.get("bookmarkReview").then(r=>r.bookmarkReview?.approved)',
                ),
              "Firefox approval",
            );
          } else {
            await settings.locator("#approve-bookmarks").click({ timeout: 5000 });
            await until(
              () =>
                worker.evaluate(
                  async () =>
                    (await chrome.storage.session.get("bookmarkReview")).bookmarkReview?.approved,
                ),
              "Chrome approval",
            );
          }
        };
        const apply = async (edits) => {
          const { previewId } = await read({ cmd: "preview", edits });
          const request = { cmd: "apply", previewId };
          assert.equal((await invoke(request)).error.code, "approval_required");
          await approve();
          const receipt = await read(request);
          assert.equal(receipt.state, "complete", JSON.stringify(receipt));
          assert.deepEqual(await read(request), receipt);
          return receipt.confirmed;
        };
        const [folder] = await apply(proposal.edits);
        const [first, second, third, fourth] = await apply(
          ["first", "second", "third", "fourth"].map((title, index) => ({
            op: "create",
            title,
            url: index < 2 ? guide : site.url + title,
            parentId: folder,
          })),
        );
        const children = () => read({ cmd: "children", parentId: folder });
        const order = async () => (await children()).items.map((row) => row.id);
        assert.deepEqual(await order(), [first, second, third, fourth]);
        const groups = await read({ cmd: "duplicates", parentId: folder });
        assert.equal(groups.items.length, 2);
        assert.equal(groups.items[0].group, groups.items[1].group);
        const { nextCursor } = await read({ cmd: "children", parentId: folder, limit: 1 });
        await apply([{ op: "move", id: first, parentId: folder, index: 2 }]);
        assert.equal(
          (await invoke({ cmd: "children", parentId: folder, limit: 1, cursor: nextCursor })).error
            .code,
          "stale_cursor",
        );
        assert.deepEqual(await order(), [second, third, first, fourth]);
        await apply([
          { op: "move", id: first, parentId: folder, index: 0 },
          { op: "move", id: third, parentId: folder, index: 3 },
        ]);
        assert.deepEqual(await order(), [first, second, fourth, third]);
        await apply([{ op: "move", id: third, parentId, index: 0 }]);
        assert.deepEqual(await order(), [first, second, fourth]);
        await apply([{ op: "move", id: third, parentId: folder, index: 2 }]);
        assert.deepEqual(await order(), [first, second, third, fourth]);
        const { previewId } = await read({ cmd: "preview", edits: [{ op: "remove", id: first }] });
        await approve();
        if (browser === "firefox")
          await firefox.evaluate(
            fxSettings,
            `browser.bookmarks.update(${JSON.stringify(first)},{title:"other"})`,
          );
        else await worker.evaluate((id) => chrome.bookmarks.update(id, { title: "other" }), first);
        assert.equal((await invoke({ cmd: "apply", previewId })).error.code, "stale_preview");
        assert.equal((await children()).items[0].title, "other");
        await apply([
          { op: "remove", id: first },
          { op: "remove", id: second },
          { op: "remove", id: third },
          { op: "remove", id: fourth },
        ]);
        const [shared] = await apply(
          ["A", browser === "chrome" ? "B" : "C"].map((title) => ({
            op: "create",
            parentId: folder,
            title,
            url: site.url + "book-" + title,
          })),
        );
        clients[browser] = { approve, read, invoke, folder, children, shared, apply };
      }
    });
    const { chrome: left, firefox: right } = clients;
    const peer = await (await daemon.get("/profiles")).json();
    const peerLabel = (browser) => {
      const { id, alias } = peer.find((p) => p.browser === browser);
      return alias + " (" + id + ")";
    };
    const start = {
      cmd: "sync_preview",
      parentId: left.folder,
      peerFolderId: right.folder,
      peerProfile: peer.find((p) => p.browser === "firefox").id,
    };
    const peers = [
      {
        name: "chrome",
        api: "chrome",
        client: left,
        pause: pauseChrome,
        evaluate: (expr) => settings.evaluate(expr),
      },
      {
        name: "firefox",
        api: "browser",
        client: right,
        pause: pauseFirefox,
        evaluate: (expr) => firefox.evaluate(fxSettings, expr),
      },
    ];
    await step("a disconnect or a closed task cancels both bookmark previews", async () => {
      assert.equal((await left.invoke(start)).error.code, "needs_permission");
      for (const browser of ["firefox", "chrome"]) await toggle(browser, "syncBookmarks", true);
      const sessions = () =>
        Promise.all(
          peers.map((p) =>
            p.evaluate(
              'chrome.storage.session.get("sessions").then(({sessions})=>JSON.stringify(Object.entries(sessions).map(([name,task])=>[name,task.generation]).sort()))',
            ),
          ),
        );
      const dismissed = (p) =>
        until(
          () =>
            p.evaluate(
              'chrome.storage.session.get("bookmarkReview").then(({bookmarkReview})=>!bookmarkReview)',
            ),
          p.name + " dismissed the interrupted sync",
        );
      const ordinary = ["sync-" + "A".repeat(26), "sync-" + "B".repeat(26)];
      const pages = new Map();
      for (const [i, p] of peers.entries()) {
        const { tabId } = await call(
          ordinary[i],
          "navigate",
          { url: site.url + "?picker=" + p.name },
          p.name,
        );
        pages.set(p, { tabId, name: ordinary[i] });
      }
      const retained = await sessions();
      const contents = () =>
        Promise.all(
          peers.map(async ({ client }) =>
            (await client.children()).items.map(({ id, title, index }) => ({ id, title, index })),
          ),
        );
      const original = await contents();
      for (const [source, target] of [peers, peers.toReversed()]) {
        const request = {
          cmd: "sync_preview",
          parentId: source.client.folder,
          peerFolderId: target.client.folder,
          peerProfile: peer.find((p) => p.browser === target.name).id,
        };
        for (const offline of [target, source]) {
          const { previewId } = await source.client.read(request);
          if (offline === target) {
            const { tabId, name } = pages.get(target);
            const choices = await target.evaluate(`(async()=>{
 const review=await chrome.runtime.sendMessage({inbox:"choose",tabs:[${tabId}]});
 if(review.error)throw new Error(review.error);
 const {handoff,sessions}=await chrome.storage.session.get(["handoff","sessions"]);
 const temporary=Object.keys(sessions).filter(key=>sessions[key].temporary);
 await chrome.runtime.sendMessage({inbox:"dismiss",review:review.id});
 return JSON.stringify({temporary,options:Object.keys(handoff.choices)});
})()`);
            const { temporary, options } = JSON.parse(choices);
            assert.equal(temporary.length, 1);
            assert.equal(options.includes(temporary[0]), false);
            assert.ok(options.includes(name), "the inbox lists the ordinary task during sync");
          }
          await source.client.approve();
          await target.client.approve();
          const connected = offline === source ? target : source;
          await offline.pause(true);
          await browsersAre([connected.name], "one side of the sync disconnected");
          if (offline === target) {
            await until(async () => {
              const response = await source.client.invoke({ cmd: "sync_cancel", previewId });
              if (response.error?.code === "busy") return false;
              assert.equal(response.result?.state, "cancelled", JSON.stringify(response));
              return true;
            }, "cancel while the peer is offline");
          }
          await dismissed(connected);
          await offline.pause(false);
          await browsersAre(["chrome", "firefox"], "both sync profiles reconnected");
          await dismissed(offline);
          await until(
            async () => (await sessions()).every((s, i) => s === retained[i]),
            "retire only the temporary task",
          );
          const stopped = await source.client.read({ cmd: "sync_status", previewId });
          assert.equal(stopped.state, "cancelled");
          assert.deepEqual(await source.client.read({ cmd: "sync_apply", previewId }), stopped);
          assert.deepEqual(await contents(), original);
        }
      }
      for (const name of ordinary) await call(name, "close_session");
      const closing = await left.read(start);
      await left.approve();
      await right.approve();
      await call("library-chrome", "close_session");
      await Promise.all(peers.map(dismissed));
      assert.equal(
        (await left.invoke({ cmd: "sync_apply", previewId: closing.previewId })).error?.code,
        "stale_preview",
      );
      assert.deepEqual(await contents(), original);
    });
    await step("two-way sync applies only the changes approved in both profiles", async () => {
      const firstSync = await left.read(start);
      assert.deepEqual(
        firstSync.sides.map((v) => v.changes.map((c) => c.after.title)),
        [["C"], ["B"]],
      );
      const dispatch = { cmd: "sync_apply", previewId: firstSync.previewId };
      const reverse = await right.invoke({
        cmd: "sync_preview",
        parentId: right.folder,
        peerFolderId: left.folder,
        peerProfile: peer.find((p) => p.browser === "chrome").id,
      });
      assert.equal(reverse.error.code, "busy");
      await settings.getByText(peerLabel("firefox"), { exact: true }).waitFor({ timeout: 5000 });
      await until(
        () =>
          firefox.evaluate(
            fxSettings,
            `document.querySelector("#approve-bookmarks")?.closest("section")?.textContent.includes(${JSON.stringify(peerLabel("chrome"))})`,
          ),
        "Firefox shows the other profile's alias and ID",
      );
      await mkdir("dist/qa", { recursive: true });
      await settings
        .locator("section")
        .filter({ has: settings.locator("#approve-bookmarks") })
        .last()
        .screenshot({ path: "dist/qa/bookmark-sync.png", timeout: 5000 });
      const titles = async (c) => (await c.children()).items.map((row) => row.title);
      await left.approve();
      assert.equal((await left.invoke(dispatch)).error.code, "approval_required");
      assert.equal((await left.invoke({ ...dispatch, cmd: "apply" })).error.code, "invalid_args");
      assert.deepEqual(await titles(left), ["A", "B"]);
      assert.deepEqual(await titles(right), ["A", "C"]);
      await right.approve();
      const outcome = await left.read(dispatch);
      assert.equal(outcome.state, "complete", JSON.stringify(outcome));
      assert.deepEqual(await left.read(dispatch), outcome);
      assert.deepEqual(await left.read({ ...dispatch, cmd: "sync_status" }), outcome);
      for (const client of [left, right]) assert.deepEqual(await titles(client), ["A", "B", "C"]);
      const savedPair = { cmd: "sync_preview", pairId: outcome.pairId };
      const next = await left.read(savedPair);
      assert.equal(
        (await left.invoke({ cmd: "sync_forget", pairId: outcome.pairId })).error.code,
        "busy",
      );
      assert.deepEqual(
        next.sides.map((s) => s.changes),
        [[], []],
      );
      await left.read({ cmd: "sync_cancel", previewId: next.previewId });
      const beforeRename = await left.read(savedPair);
      await left.approve();
      await right.approve();
      await cli("profiles", "rename", start.peerProfile, "reading");
      assert.equal(
        (await left.invoke({ cmd: "sync_apply", previewId: beforeRename.previewId })).error.code,
        "stale_preview",
      );
      const revised = { title: "New chapter", url: site.url + "chapter#opening" };
      await right.apply([{ op: "update", id: right.shared, ...revised }]);
      const revision = await left.read(savedPair);
      assert.deepEqual(
        revision.sides.map((s) => s.changes.length),
        [1, 0],
      );
      const [change] = revision.sides[0].changes;
      assert.equal(change.op, "update");
      assert.equal(change.before.title, "A");
      assert.equal(change.after.title, revised.title);
      assert.equal(change.after.url, revised.url);
      const confirm = { cmd: "sync_apply", previewId: revision.previewId };
      await left.approve();
      assert.equal((await left.invoke(confirm)).error.code, "approval_required");
      assert.deepEqual(await titles(left), ["A", "B", "C"]);
      await right.approve();
      assert.equal((await left.read(confirm)).state, "complete");
      for (const client of [left, right]) {
        const {
          items: [item],
        } = await client.read({ cmd: "get", id: client.shared, fullUrls: true });
        assert.equal(item.id, client.shared);
        assert.equal(item.title, revised.title);
        assert.equal(item.url, revised.url);
      }
      await left.apply([{ op: "rename", id: left.shared, title: "Left" }]);
      await right.apply([{ op: "rename", id: right.shared, title: "Right" }]);
      const conflict = await left.read(savedPair);
      assert.equal(conflict.conflicts[0].reason, "different_values");
      const resolved = await left.read({ ...savedPair, decisions: { [left.shared]: "first" } });
      assert.deepEqual(
        resolved.sides.map((s) => s.changes.length),
        [0, 1],
      );
      await left.approve();
      await right.approve();
      await worker.evaluate((id) => chrome.bookmarks.update(id, { title: "Late" }), left.shared);
      assert.equal(
        (await left.invoke({ cmd: "sync_apply", previewId: resolved.previewId })).error.code,
        "stale_preview",
      );
      assert.deepEqual(await titles(right), ["Right", "B", "C"]);
      await left.read({ cmd: "sync_forget", pairId: outcome.pairId });
    });
    await step(
      "sync checks the chosen folder in a library with thousands of other bookmarks",
      async () => {
        const folders = await Promise.all(
          peers.map((p) =>
            p.evaluate(`(async()=>{
 const b=${p.api}.bookmarks;
 const parentId=${JSON.stringify(p.client.folder)};
 const shelf=await b.create({parentId,title:"Shelf"});
 const other=await b.create({parentId,title:"Shelf"});
 const folder=await b.create({parentId:shelf.id,title:"Guides"});
 await b.create({parentId:folder.id,title:${JSON.stringify(p.name)},url:${JSON.stringify(site.url + "guide/" + p.name)}});
 const archive=await b.create({parentId,title:"Archive"});
 for(let n=0;n<2001;n++)await b.create({parentId:archive.id,title:"Entry "+n,url:${JSON.stringify(site.url)}+"archive/"+n});
 return {folder:folder.id,other:other.id,archive:archive.id};
})()`),
          ),
        );
        const pair = {
          cmd: "sync_preview",
          parentId: folders[0].folder,
          peerProfile: start.peerProfile,
          peerFolderId: folders[1].folder,
        };
        for (const [i, p] of peers.entries()) {
          const direct = await p.client.invoke({
            cmd: "sync_preview",
            parentId: folders[i].archive,
            peerProfile: peer.find((row) => row.browser !== p.name).id,
            peerFolderId: folders[1 - i].folder,
          });
          assert.equal(direct.error?.code, "result_too_large", JSON.stringify(direct.error));
        }
        const approve = async () => {
          const { previewId, sides } = await left.read(pair);
          assert.deepEqual(
            sides.map((s) => s.changes.length),
            [1, 1],
          );
          for (const [i, p] of peers.entries()) {
            const label = "Shelf / Guides · ID " + folders[i].folder;
            await until(
              () =>
                p.evaluate(
                  `document.querySelector("#approve-bookmarks")?.closest("section")?.textContent.includes(${JSON.stringify(label)})`,
                ),
              p.name + " shows the folder path and ID",
            );
          }
          await left.approve();
          await right.approve();
          return { cmd: "sync_apply", previewId };
        };
        for (const [i, p] of peers.entries()) {
          const stale = await approve();
          await p.evaluate(
            `${p.api}.bookmarks.move(${JSON.stringify(folders[i].folder)},{parentId:${JSON.stringify(folders[i].other)}}).then(()=>true)`,
          );
          assert.equal((await left.invoke(stale)).error?.code, "stale_preview");
        }
        const confirmed = await approve();
        for (const [i, p] of peers.entries()) {
          await p.evaluate(
            `${p.api}.bookmarks.create({parentId:${JSON.stringify(folders[i].archive)},title:"New note",url:${JSON.stringify(site.url + "late")}}).then(()=>true)`,
          );
        }
        const synced = await left.read(confirmed);
        assert.equal(synced.state, "complete", JSON.stringify(synced));
        for (const [i, p] of peers.entries()) {
          const { items } = await p.client.read({ cmd: "children", parentId: folders[i].folder });
          assert.deepEqual(
            items.map((row) => row.title),
            ["chrome", "firefox"],
          );
          assert.equal(
            await p.evaluate(
              `${p.api}.bookmarks.getChildren(${JSON.stringify(folders[i].archive)}).then(rows=>rows.length)`,
            ),
            2002,
          );
        }
        await left.read({ cmd: "sync_forget", pairId: synced.pairId });
        // Each archive now fits on its own. Combining the two would add one link to each.
        for (const [i, p] of peers.entries()) {
          const { archive, other } = folders[i];
          assert.equal(
            await p.evaluate(`(async()=>{
 const b=${p.api}.bookmarks;
 const items=await b.getChildren(${JSON.stringify(archive)});
 for(const index of [2001,2000-${i}]) await b.move(items[index].id,{parentId:${JSON.stringify(other)}});
 return (await b.getChildren(${JSON.stringify(archive)})).length;
})()`),
            2000,
          );
        }
        // Clear recovery records while the workers check the proposed folder sizes.
        const clearRecovery = (p) =>
          p.evaluate(`(async()=>{
 const storage=${p.api}.storage;
 const {bookmarkRecovery}=await storage.local.get("bookmarkRecovery");
 for(const record of bookmarkRecovery) {
   await storage.session.set({discardRecovery:record.id});
   await storage.session.remove("discardRecovery");
 }
 return bookmarkRecovery.length;
})()`);
        const [leftCount, rightCount, overflow] = await Promise.all([
          clearRecovery(peers[0]),
          clearRecovery(peers[1]),
          left.invoke({
            ...pair,
            parentId: folders[0].archive,
            peerFolderId: folders[1].archive,
          }),
        ]);
        assert.ok(leftCount > 0 && rightCount > 0);
        assert.equal(overflow.error?.code, "result_too_large", JSON.stringify(overflow.error));
        assert.match(overflow.error.message, /2000 direct entries/u);
      },
    );
    for (const [source, target] of [peers, peers.toReversed()]) {
      await step(
        "sync retains the receipt when " + target.name + " disconnects during a write",
        async () => {
          const pair = [source, target];
          const folderIds = await Promise.all(
            pair.map((p, i) =>
              p.evaluate(`(async()=>{
 const b=${p.api}.bookmarks;
 const folder=await b.create({parentId:${JSON.stringify(p.client.folder)},title:"Reading queue"});
 const source=${i === 0};
 for(let n=0;n<(source ? 8 : 1);n++) {
   await b.create({parentId:folder.id,title:source ? "Chapter "+n : "Appendix",url:${JSON.stringify(site.url + p.name + "/read/")}+n});
 }
 return folder.id;
})()`),
            ),
          );
          const rows = () =>
            Promise.all(
              pair.map((p, i) =>
                p.evaluate(
                  `${p.api}.bookmarks.getChildren(${JSON.stringify(folderIds[i])}).then(rows=>JSON.stringify(rows.map(b=>[b.id,b.title,b.url])))`,
                ),
              ),
            );
          const { previewId, sides } = await source.client.read({
            cmd: "sync_preview",
            parentId: folderIds[0],
            peerFolderId: folderIds[1],
            peerProfile: peer.find((p) => p.browser === target.name).id,
          });
          assert.deepEqual(
            sides.map((s) => s.changes.length),
            [1, 8],
          );
          await source.client.approve();
          await target.client.approve();
          // Disconnect on the first real create in the destination folder.
          await target.evaluate(`(()=>{
 const events=${target.api}.bookmarks.onCreated;
 const pause=(_id,bookmark)=>{
   if(bookmark.parentId!==${JSON.stringify(folderIds[1])})return;
   events.removeListener(pause);
   void chrome.storage.local.set({paused:true});
 };
 events.addListener(pause);
 return true;
})()`);
          const apply = { cmd: "sync_apply", previewId };
          const stopped = await source.client.read(apply);
          assert.equal(stopped.state, "stopped", JSON.stringify(stopped));
          await browsersAre([source.name], "destination disconnected during a write");
          await target.pause(false);
          await browsersAre(["chrome", "firefox"], "destination reconnected after a write");
          const after = await rows();
          const [first, second] = after.map((row) => JSON.parse(row));
          assert.equal(first.length, 9);
          assert.equal(first.at(-1)[1], "Appendix");
          assert.deepEqual(stopped.confirmed[0], [first.at(-1)[0]]);
          const chapters = second.filter(([, title]) => title.startsWith("Chapter "));
          assert.ok(chapters.length > 0 && chapters.length < 8);
          const localIDs = chapters.map(([id]) => id);
          await until(
            async () =>
              (await target.evaluate(`chrome.storage.local.get("bookmarkReceipts").then(({bookmarkReceipts})=>{
 const receipt=bookmarkReceipts.find(r=>r.id===${JSON.stringify(previewId)});
 return receipt?.uncertain===undefined && JSON.stringify(receipt?.confirmed);
})`)) === JSON.stringify(localIDs),
            target.name + " read back the links it wrote before disconnecting",
          );
          const acknowledged = stopped.confirmed[1] ?? [];
          assert.deepEqual(
            acknowledged,
            chapters.slice(0, acknowledged.length).map(([id]) => id),
          );
          if (stopped.uncertain) assert.deepEqual(stopped.uncertain, [1, acknowledged.length]);
          if (chapters.length !== acknowledged.length) {
            assert.equal(chapters.length, acknowledged.length + 1);
            assert.ok(stopped.uncertain);
          }
          assert.deepEqual(await source.client.read({ cmd: "sync_status", previewId }), stopped);
          assert.deepEqual(await source.client.read(apply), stopped);
          assert.deepEqual(await rows(), after);
        },
      );
    }
    for (const browser of ["firefox", "chrome"]) {
      await toggle(browser, "syncBookmarks", false);
      await toggle(browser, "editBookmarks", false);
      await call("library-" + browser, "close_session");
    }
    for (const source of ["suggestions", "bookmarks", "history"])
      await toggle("firefox", source, false);
    await settings.close();
    await firefox.send("browsingContext.close", { context: fxSettings });

    const openSettings = async (browser) => {
      const isFx = browser === "firefox";
      const page = isFx
        ? await firefox.openExtensionPage("app.html#approvals")
        : await context.newPage();
      if (!isFx) await page.goto(new URL("app.html#approvals", worker.url()).href);
      const evaluate = (expression) =>
        isFx ? firefox.evaluate(page, expression) : page.evaluate(expression);
      const visible = (sel) =>
        until(
          () => evaluate("!!document.querySelector(" + JSON.stringify(sel) + ")"),
          browser + " " + sel,
        );
      const click = async (sel) => {
        await visible(sel);
        if (isFx) await firefox.click(page, sel);
        else await page.locator(sel).click({ timeout: 5000 });
      };
      const toggle = async (key, enabled) => {
        await click('[data-settings-tab="permissions"]');
        const selector = '[role="switch"][data-access="' + key + '"]';
        await visible(selector + '[aria-checked="' + !enabled + '"]');
        await click(selector);
        await visible(selector + '[aria-checked="' + enabled + '"]');
        await click('[data-settings-tab="approvals"]');
      };
      const close = () =>
        isFx ? firefox.send("browsingContext.close", { context: page }) : page.close();
      return { page, evaluate, visible, click, toggle, close };
    };

    for (const browser of ["chrome", "firefox"]) {
      await step(browser + " inbox delivers reviewed items only to the selected task", async () => {
        const client = "sync-" + (browser === "chrome" ? "A" : "B").repeat(26);
        const src = "source-" + browser;
        const other = "other-" + browser;
        const url = site.url + "?private=handoff-" + browser + "#section";
        await call(src, "navigate", { url }, browser);
        const request = (cmd, id) => call(client, "inbox", { cmd, id }, browser);
        const read = (session, id, cmd = "get") => command(session, "inbox", { cmd, id }, browser);
        assert.deepEqual((await request("list")).items, []);
        const isFx = browser === "firefox";
        const { page, evaluate, visible, click, close } = await openSettings(browser);
        const id = await evaluate(
          `chrome.tabs.query({}).then(ts=>ts.find(t=>t.url===${JSON.stringify(url)}).id)`,
        );
        const preview = async (selected = [id]) => {
          await click("#inbox-tabs");
          for (const tab of selected) await click('[data-inbox-tab="' + tab + '"]');
          await click("#inbox-preview");
          await visible("#inbox-destination");
          assert.equal(
            await evaluate(
              'document.querySelector("#inbox-review").textContent.includes("private=")',
            ),
            false,
          );
          await evaluate(
            `(()=>{const select=document.querySelector("#inbox-destination");select.value=${JSON.stringify(client)};select.dispatchEvent(new Event("change",{bubbles:true}))})()`,
          );
          await visible("#inbox-send:enabled");
        };
        const send = async () => {
          await click("#inbox-send");
          await visible("#inbox-tabs");
          return (await request("list")).items.at(-1);
        };
        await preview();
        await click("#inbox-cancel");
        await visible("#inbox-tabs");
        assert.deepEqual((await request("list")).items, []);
        await preview();
        if (!isFx) await page.locator("#inbox-review").screenshot({ path: "dist/qa/inbox.png" });
        const item = await send();
        assert.equal(item.kind, "page");
        assert.equal(item.origin, new URL(site.url).origin);
        assert.equal("source" in item, false);
        assert.equal((await read(other, item.id)).error.code, "item_unavailable");
        assert.equal((await read(client, item.id, "ack")).error.code, "unread");
        const content = await request("get", item.id);
        assert.equal(content.source, site.url);
        assert.deepEqual(await request("get", item.id), content);
        assert.equal((await request("status", item.id)).status, "read");
        const ack = await request("ack", item.id);
        assert.equal(ack.status, "acknowledged");
        assert.deepEqual(await request("ack", item.id), ack);
        assert.deepEqual(await request("status", item.id), ack);
        const afterAck = await request("list");
        assert.deepEqual(afterAck.items, []);
        assert.equal(afterAck.total, 0);
        assert.equal(afterAck.receiptCount, 1);
        assert.deepEqual(afterAck.receipts, [{ id: item.id, ...ack }]);
        assert.equal((await read(client, item.id)).error.code, "item_unavailable");
        await preview();
        await click('#inbox-review [role="switch"][aria-labelledby="url-detail-label"]');
        const second = await send();
        await visible(
          '#inbox-review time[datetime="' + new Date(second.expires).toISOString() + '"]',
        );
        assert.equal(
          await evaluate(
            'document.querySelector("#inbox-review").textContent.includes("private=")',
          ),
          false,
        );
        assert.notEqual(second.id, item.id);
        const limited = await call(client, "inbox", { cmd: "list", limit: 1 }, browser);
        assert.deepEqual(limited.items, [second]);
        assert.deepEqual(limited.receipts, afterAck.receipts);
        assert.equal((await request("get", second.id)).source, url);
        await click('[data-revoke="' + second.id + '"]');
        await until(
          async () => (await read(client, second.id)).error?.code === "item_unavailable",
          "revoked item",
        );
        await preview();
        const stale = await send();
        await preview();
        await call(client, "close_session");
        assert.equal((await read(client, stale.id)).error.code, "item_unavailable");
        await visible("#inbox-send:disabled");
        await click("#inbox-cancel");
        await visible("#inbox-tabs");
        await preview();
        await call(src, "navigate", { url: site.url + "?changed" });
        await visible("#inbox-tabs");
        assert.deepEqual((await request("list")).items, []);
        const selected = [];
        for (let i = 0; i < 10; i++) {
          const tab = await call(src, "navigate", {
            url: site.url + "?private=" + i,
            newTab: true,
          });
          selected.push(tab.tabId);
        }
        const list = () => call(client, "inbox", { cmd: "list", limit: 50 }, browser);
        for (const count of [1, 10, 10, 10, 10]) {
          await preview(selected.slice(0, count));
          await send();
        }
        const before = await list();
        assert.equal(before.total, 41);
        assert.equal(before.items.length, 41);
        assert.equal((await request("list")).items.length, 10);
        await preview(selected);
        await click("#inbox-send");
        await visible('#inbox-review [role="alert"]');
        assert.deepEqual(await list(), before);
        await click("#inbox-review [data-inbox-entry='0']");
        await send();
        assert.equal((await list()).total, 50);
        await close();
        for (const name of [src, client, other]) await call(name, "close_session");
      });
    }

    for (const browser of ["chrome", "firefox"]) {
      await step(browser + " restores one new tab per approved workspace position", async () => {
        const source = "friday-" + browser;
        const target = "monday-" + browser;
        const send = (s, args) => call(s, "workspace", args, browser);
        const denied = async (s, args, code) => {
          const reply = await command(s, "workspace", args, browser);
          assert.equal(reply.error?.code, code, JSON.stringify(reply));
        };
        const ui = await openSettings(browser);
        const approve = async () => {
          await ui.click("#approve-workspace");
          await ui.visible("#workspace-review [role=status]");
        };
        await denied(source, { cmd: "list" }, "needs_permission");
        await ui.toggle("workspaces", true);
        const urls = ["a", "b", "a"].map((value) => site.url + "?test=" + value);
        const tabIds = [];
        for (const url of urls) {
          const { tabId } = await call(source, "navigate", { newTab: true, url }, browser);
          tabIds.push(tabId);
        }
        const capture = { cmd: "preview", name: "Field notes", tabIds };
        await denied(target, capture, "invalid_args");
        const stale = await send(source, capture);
        await approve();
        await call(source, "navigate", { url: site.url + "?new" });
        await denied(source, { cmd: "save", previewId: stale.previewId }, "stale_preview");
        await call(source, "navigate", { url: urls[2] });
        const preview = await send(source, capture);
        const save = { cmd: "save", previewId: preview.previewId };
        await denied(source, save, "approval_required");
        assert.equal(JSON.stringify(preview).includes("?test"), false);
        await approve();
        const saved = await send(source, save);
        const { id, revision } = saved;
        assert.equal(saved.count, 3);
        assert.deepEqual((await send(target, { cmd: "list" })).items, [saved]);
        const plan = { cmd: "plan", id, revision };
        await denied(source, plan, "session_not_empty");
        await denied(target, { ...plan, revision: revision + 1 }, "stale_revision");
        const cancelled = await send(target, plan);
        await ui.click("#cancel-workspace");
        await ui.visible("body:not(:has(#workspace-review))");
        await denied(target, { cmd: "restore", planId: cancelled.planId }, "stale_preview");
        assert.equal((await call(target, "list_tabs")).tabs.length, 0);
        const { planId } = await send(target, plan);
        const restore = { cmd: "restore", planId };
        const duplicate = { workspaceReviewAction: "approve", id: planId, indices: [0, 0] };
        assert.equal(
          await ui.evaluate(`chrome.runtime.sendMessage(${JSON.stringify(duplicate)})`),
          false,
        );
        for (const action of ["cancel", "approve"]) {
          const stale = { workspaceReviewAction: action, id: cancelled.planId, indices: [0] };
          assert.equal(
            await ui.evaluate(`chrome.runtime.sendMessage(${JSON.stringify(stale)})`),
            false,
          );
        }
        await denied(target, restore, "approval_required");
        await ui.visible("#approve-workspace");
        if (browser === "chrome")
          await ui.page.locator("#workspace-review").screenshot({ path: "dist/qa/workspace.png" });
        await approve();
        const activeTab = () =>
          ui.evaluate("chrome.tabs.query({active:true,currentWindow:true}).then(([tab])=>tab.id)");
        const originalActive = await activeTab();
        assert.equal((await send(target, restore)).accepted, true);
        assert.equal((await send(target, restore)).accepted, undefined);
        const status = () => send(target, { cmd: "status", planId });
        await until(
          async () => (await status()).state !== "opening",
          "finish workspace restore",
          40000,
        );
        const receipt = await status();
        assert.equal(receipt.state, "complete", JSON.stringify(receipt));
        assert.equal(new Set(receipt.opened).size, 3);
        assert.deepEqual(receipt.ordinals, [0, 1, 2]);
        assert.equal(await activeTab(), originalActive);
        assert.deepEqual(receipt.created, receipt.opened);
        assert.deepEqual(await send(target, restore), receipt);
        const reopened = (await call(target, "list_tabs")).tabs;
        assert.deepEqual(
          reopened.map((t) => t.tabId),
          receipt.opened,
        );
        assert.deepEqual(
          reopened.map((t) => t.url),
          urls,
        );
        await call(target, "close_session");
        const last = await send(target, plan);
        await ui.click("#workspace-review li:nth-child(1) input");
        await ui.click("#workspace-review li:nth-child(2) input");
        await approve();
        const single = { cmd: "restore", planId: last.planId };
        const before = await activeTab();
        const accepted = await send(target, single);
        assert.equal(accepted.count, 1);
        assert.deepEqual(accepted.ordinals, [2]);
        const done = await until(
          async () => {
            const progress = await send(target, { ...single, cmd: "status" });
            return progress.state !== "opening" && progress;
          },
          "restore the last copy",
          40000,
        );
        assert.equal(done.state, "complete", JSON.stringify(done));
        assert.deepEqual(done.ordinals, [2]);
        assert.deepEqual(await send(target, single), done);
        assert.equal(await activeTab(), before);
        const copy = (await call(target, "list_tabs")).tabs;
        assert.equal(copy.length, 1);
        assert.equal(copy[0].url, urls[2]);
        assert.deepEqual(done.opened, [copy[0].tabId]);
        await call(target, "close_session");
        const interrupted = await send(target, plan);
        await approve();
        const resumePlan = { ...plan, planId: interrupted.planId };
        const originalRestore = { cmd: "restore", planId: interrupted.planId };
        // Disconnect when the browser has recorded the second tab, before the third request.
        await ui.evaluate(`(()=>{
 const changes=chrome.storage.onChanged;
 const pause=(delta,area)=>{
   if(area!=="session")return;
   const hit=Object.values(delta).some(({newValue})=>{
     const row=newValue?.receipt;
     return row?.planId===${JSON.stringify(interrupted.planId)} && row.created.length===2;
   });
   if(!hit)return;
   changes.removeListener(pause);
   void chrome.storage.local.set({paused:true});
 };
 changes.addListener(pause);
 return true;
})()`);
        await send(target, originalRestore);
        await browsersAre(
          [browser === "chrome" ? "firefox" : "chrome"],
          "interrupt the second open",
        );
        await (browser === "chrome" ? pauseChrome : pauseFirefox)(false);
        await browsersAre(["chrome", "firefox"], "reconnect after an interrupted open");
        const interruptedStatus = { cmd: "status", planId: interrupted.planId };
        const stopped = await send(target, interruptedStatus);
        assert.ok(["stopped", "outcome_unknown"].includes(stopped.state), JSON.stringify(stopped));
        assert.equal(stopped.created.length, 2);
        assert.equal(stopped.next + Number(stopped.uncertain !== undefined), 2);
        assert.deepEqual(await send(target, originalRestore), stopped);
        const owned = async () => (await call(target, "list_tabs")).tabs.map((t) => t.tabId);
        const kept = await owned();
        assert.equal(kept[0], stopped.opened[0]);
        assert.ok(kept.every((id) => stopped.created.includes(id)));
        await denied(target, plan, "session_not_empty");
        const revokedPlan = await send(target, resumePlan);
        await ui.click("#workspace-checked-tabs");
        await approve();
        await ui.toggle("workspaces", false);
        await ui.visible("body:not(:has(#workspace-review))");
        await denied(target, resumePlan, "needs_permission");
        await ui.toggle("workspaces", true);
        await denied(target, { cmd: "restore", planId: revokedPlan.planId }, "stale_preview");
        assert.deepEqual(await send(target, interruptedStatus), stopped);
        const stalePlan = await send(target, resumePlan);
        await ui.click("#workspace-checked-tabs");
        await approve();
        const extra = await call(
          target,
          "navigate",
          { url: site.url + "?extra", newTab: true },
          browser,
        );
        await denied(target, { cmd: "restore", planId: stalePlan.planId }, "stale_session");
        await call(target, "close_tab", { tabId: extra.tabId }, browser);
        assert.deepEqual(await owned(), kept);
        const continuation = await send(target, resumePlan);
        assert.deepEqual(continuation.pages, [{ ordinal: 2, origin: new URL(urls[2]).origin }]);
        const dispatch = { cmd: "restore", planId: continuation.planId };
        await denied(target, dispatch, "approval_required");
        await ui.visible("#approve-workspace:disabled");
        await ui.visible("#workspace-checked-tabs");
        await ui.visible('[data-workspace-repeat="2"]');
        assert.equal(
          await ui.evaluate('document.querySelectorAll("#workspace-review li").length'),
          1,
        );
        if (browser === "chrome")
          await ui.page
            .locator("#workspace-review")
            .screenshot({ path: "dist/qa/workspace-continue.png" });
        await ui.click("#workspace-checked-tabs");
        await approve();
        assert.deepEqual((await send(target, dispatch)).ordinals, [2]);
        const finished = await until(
          async () => {
            const row = await send(target, { ...dispatch, cmd: "status" });
            return row.state !== "opening" && row;
          },
          "open only the unattempted copy",
          40000,
        );
        assert.equal(finished.state, "complete", JSON.stringify(finished));
        assert.deepEqual(finished.ordinals, [2]);
        assert.equal(finished.opened.length, 1);
        assert.deepEqual(await send(target, originalRestore), stopped);
        assert.deepEqual(await send(target, interruptedStatus), stopped);
        assert.deepEqual(await send(target, dispatch), finished);
        assert.deepEqual(await owned(), [...kept, ...finished.opened]);
        await denied(target, resumePlan, "stale_preview");
        await call(target, "close_session");
        await denied(target, resumePlan, "stale_preview");
        assert.deepEqual(await owned(), []);
        await call(target, "close_session");
        assert.deepEqual(
          (await call(source, "list_tabs")).tabs.map((t) => t.tabId),
          tabIds,
        );
        const remove = await send(source, { cmd: "delete_preview", id, revision });
        await approve();
        assert.equal(
          (await send(source, { cmd: "delete", previewId: remove.previewId })).deleted,
          id,
        );
        assert.deepEqual((await send(source, { cmd: "list" })).items, []);
        await call(source, "close_session");
        await ui.toggle("workspaces", false);
        await ui.close();
      });
    }

    for (const browser of ["chrome", "firefox"]) {
      await step(browser + " checks mute approvals and separates download evidence", async () => {
        const ui = await openSettings(browser);
        const s = "activity-" + browser;
        const read = (action, args) => call(s, action, args, browser);
        const refuse = async (action, args, code) => {
          const reply = await command(s, action, args, browser);
          assert.equal(reply.error?.code, code, JSON.stringify(reply));
        };
        const tabs = (args) => read("tabs", args);
        await refuse("tabs", { cmd: "inspect" }, "needs_permission");
        await ui.toggle("taskTabs", true);
        const ids = [];
        for (const suffix of ["first", "second", "first"]) {
          const { tabId } = await read("navigate", {
            newTab: true,
            url: site.url + "?v=" + suffix,
          });
          ids.push(tabId);
        }
        const inspect = () => tabs({ cmd: "inspect" });
        const rows = await inspect();
        assert.deepEqual(rows.duplicates, [[ids[0], ids[2]]]);
        assert.equal(JSON.stringify(rows).includes("?v="), false);
        assert.equal(Object.hasOwn(rows, "unknownLastAccessed"), false);
        const api = browser === "firefox" ? "browser" : "chrome";
        const originalTab = await ui.evaluate(
          api + ".tabs.query({active:true,currentWindow:true}).then(([tab])=>tab.id)",
        );
        const activate = (id) =>
          ui.evaluate(api + ".tabs.update(" + id + ",{active:true}).then(tab=>tab.id)");
        for (const id of ids) await activate(id);
        await activate(originalTab);
        const baseline = await inspect();
        assert.ok(
          baseline.items.every((t) => !t.active && t.lastAccessed > 0),
          JSON.stringify(baseline),
        );
        const inspectedBefore = (lastAccessedBefore) =>
          tabs({ cmd: "inspect", fields: ["active"], lastAccessedBefore });
        const oldest = Math.min(...baseline.items.map((t) => t.lastAccessed));
        assert.deepEqual((await inspectedBefore(oldest)).items, []);
        const cutoff = baseline.observedAt + 60000;
        const filtered = await inspectedBefore(cutoff);
        assert.equal(filtered.unknownLastAccessed, 0);
        assert.deepEqual(
          filtered.items.map((t) => t.tabId),
          ids,
        );
        assert.deepEqual(filtered.duplicates, rows.duplicates);
        assert.ok(filtered.items.every((t) => !Object.hasOwn(t, "lastAccessed")));
        await activate(ids[0]);
        const inactive = await inspectedBefore(cutoff);
        assert.deepEqual(
          inactive.items.map((t) => t.tabId),
          ids.slice(1),
        );
        assert.deepEqual(inactive.duplicates, []);
        assert.equal((await inspect()).items.find((t) => t.tabId === ids[0]).active, true);
        await activate(originalTab);
        for (const value of [-1, 0, "yesterday", null])
          await refuse("tabs", { cmd: "inspect", lastAccessedBefore: value }, "invalid_args");
        await refuse(
          "tabs",
          {
            cmd: "preview",
            operation: "mute",
            tabIds: [ids[2]],
            muted: true,
            lastAccessedBefore: cutoff,
          },
          "invalid_args",
        );
        const schema = await daemon.command({
          browser,
          action: "capabilities",
          args: { action: "tabs" },
        });
        assert.equal(schema.result.args.properties.lastAccessedBefore.type, "number");
        const preview = (muted) =>
          tabs({ cmd: "preview", operation: "mute", tabIds: [ids[2]], muted });
        const approve = async () => {
          await ui.click("#approve-tabs");
          await ui.visible("#task-tab-review [role=status]");
        };
        const first = await preview(true);
        assert.ok(first.previewId, JSON.stringify(first));
        await ui.visible("#approve-tabs");
        await ui.click('[data-queue-kind="tabs"]');
        await ui.visible('[data-queue-kind="tabs"][aria-pressed="true"]');
        assert.equal(
          await ui.evaluate('document.querySelector("#inbox-tabs")?.getClientRects().length ?? 0'),
          0,
        );
        if (browser === "chrome")
          await ui.page.locator("#task-tab-review").screenshot({ path: "dist/qa/task-tabs.png" });
        const change = { cmd: "apply", previewId: first.previewId };
        await refuse("tabs", change, "approval_required");
        await approve();
        await until(
          () => ui.evaluate("!document.querySelector('[data-queue-kind=\"tabs\"]')"),
          "approved tab review left the queue",
        );
        await refuse("tabs", { ...change, lastAccessedBefore: cutoff }, "invalid_args");
        await read("navigate", { url: site.url + "?changed" });
        assert.equal((await tabs(change)).results[0].state, "skipped");
        for (const muted of [true, false]) {
          const plan = await preview(muted);
          assert.ok(plan.previewId, JSON.stringify(plan));
          await approve();
          const apply = { cmd: "apply", previewId: plan.previewId };
          assert.equal((await tabs(apply)).results[0].state, "confirmed");
          assert.equal((await inspect()).items.find((t) => t.tabId === ids[2]).muted, muted);
          await refuse("tabs", apply, "stale_preview");
        }
        const group = [...ids];
        for (let i = 0; i < 5; i++) {
          const { tabId } = await read("navigate", { newTab: true, url: site.url + "?audio=" + i });
          group.push(tabId);
        }
        const mute = () => tabs({ cmd: "preview", operation: "mute", muted: true, tabIds: group });
        const pause = browser === "chrome" ? pauseChrome : pauseFirefox;
        const other = browser === "chrome" ? "firefox" : "chrome";
        const stale = await mute();
        await approve();
        await pause(true);
        await browsersAre([other], "disconnect before applying the mute");
        await pause(false);
        await browsersAre(["chrome", "firefox"], "reconnect before applying the mute");
        await ui.visible("body:not(:has(#task-tab-review))");
        await refuse("tabs", { cmd: "apply", previewId: stale.previewId }, "stale_preview");
        const batch = await mute();
        assert.ok(
          batch.decisions.every((d) => d.eligible),
          JSON.stringify(batch),
        );
        await approve();
        // Register on the Chrome worker that applies the updates. Delivery to
        // a background settings tab can lag behind the whole batch.
        const observe = browser === "chrome" ? worker : ui;
        await observe.evaluate(`(()=>{
 const changed=${api}.tabs.onUpdated;
 const pause=(id,fields)=>{
   if(id!==${group[0]} || !fields.mutedInfo?.muted)return;
   changed.removeListener(pause);
   void chrome.storage.local.set({paused:true});
 };
 changed.addListener(pause);
 return true;
})()`);
        const attempt = { cmd: "apply", previewId: batch.previewId };
        await refuse("tabs", attempt, "outcome_unknown");
        await browsersAre([other], "disconnect during mute");
        await pause(false);
        await browsersAre(["chrome", "firefox"], "reconnect after mute");
        const mutedIds = async () =>
          (await inspect()).items.filter((t) => t.muted).map((t) => t.tabId);
        const changed = await mutedIds();
        assert.ok(changed.length && changed.length < group.length, JSON.stringify(changed));
        assert.deepEqual(changed, group.slice(0, changed.length));
        await refuse("tabs", attempt, "stale_preview");
        assert.deepEqual(await mutedIds(), changed);
        await ui.visible("body:not(:has(#task-tab-review))");
        const retry = await mute();
        assert.deepEqual(
          retry.decisions.filter((d) => d.eligible).map((d) => d.tabId),
          group.slice(changed.length),
        );
        await approve();
        const resumed = await tabs({ cmd: "apply", previewId: retry.previewId });
        assert.deepEqual(
          resumed.results.filter((r) => r.state === "confirmed").map((r) => r.tabId),
          group.slice(changed.length),
        );
        assert.deepEqual(await mutedIds(), group);
        await ui.toggle("taskTabs", false);
        const list = () => read("downloads", { cmd: "list" });
        await refuse("downloads", { cmd: "list" }, "needs_permission");
        await ui.toggle("downloadRecords", true);
        const redirects = site.hits("/redirect-download.txt");
        const catalog = `http://localhost:${site.port}`;
        const editionPage = catalog + "/next?edition=2";
        const redirected = catalog + "/redirect-download.txt?edition=2";
        for (const edition of [1, 2]) {
          if (edition === 2) await read("navigate", { url: editionPage });
          await ui.evaluate(
            "chrome.downloads.download(" +
              JSON.stringify({
                url: edition === 2 ? redirected : site.url + "download.txt?edition=1",
                filename: "edition-" + edition + "/guide.txt",
                saveAs: false,
              }) +
              ")",
          );
          await until(
            async () =>
              (await list()).items.filter((d) => d.state === "complete").length === edition,
            "two local downloads",
          );
        }
        const before = site.hits("/download.txt");
        assert.equal(site.hits("/redirect-download.txt"), redirects + 1);
        await read("navigate", { url: site.url + "next" });
        await read("navigate", { url: editionPage });
        const records = await list();
        assert.equal(records.items.length, 2);
        assert.equal(JSON.stringify(records).includes("edition-"), false);
        const [a, b] = records.items;
        assert.notEqual(a.id, b.id);
        const args = { cmd: "source", id: a.id, includeHistory: true };
        const result = await read("downloads", args);
        assert.equal(result.transfer, catalog);
        assert.equal(result.referrer, null);
        assert.equal(result.history.state, "denied");
        await ui.toggle("history", true);
        const started = Date.parse(a.startTime);
        const times = await until(async () => {
          const visits = await ui.evaluate(
            `chrome.history.getVisits({url:${JSON.stringify(editionPage)}}).then(v=>v.map(row=>row.visitTime))`,
          );
          return (
            visits.some((time) => time < started) && visits.some((time) => time > started) && visits
          );
        }, "catalog visits on both sides of the download");
        const withHistory = await read("downloads", args);
        const expected = started - Math.max(...times.filter((time) => time < started));
        assert.equal(withHistory.history.state, "complete");
        assert.ok(
          withHistory.history.visits.some(
            (row) => row.reason === "host" && row.origin === catalog && row.msBefore === expected,
          ),
          JSON.stringify({ history: withHistory.history, expected }),
        );
        assert.equal(withHistory.referrer, null);
        if (browser === "firefox") await ui.toggle("history", false);
        else await worker.evaluate(() => chrome.storage.local.remove("access.history"));
        assert.equal((await read("downloads", args)).history.state, "denied");
        assert.equal(result.finalOrigin, browser === "chrome" ? new URL(site.url).origin : null);
        assert.equal(JSON.stringify(withHistory).includes("edition="), false);
        await ui.toggle("downloads", true);
        const search = await read("search", { query: "download.txt", sources: ["downloads"] });
        const searchRef = search.items[0].matches[0].id;
        const selected = await read("downloads", { cmd: "source", searchRef });
        assert.equal(selected.transfer, result.transfer);
        assert.equal(selected.finalOrigin, result.finalOrigin);
        assert.equal(selected.history.state, "skipped");
        await refuse("downloads", { ...args, searchRef }, "invalid_args");
        await ui.toggle("downloads", false);
        await refuse("downloads", { cmd: "source", searchRef }, "needs_permission");
        assert.equal((await list()).items.length, 2);
        assert.equal(site.hits("/download.txt"), before);
        assert.equal(site.hits("/redirect-download.txt"), redirects + 1);
        const recent = await ui.evaluate(
          'chrome.downloads.search({orderBy:["-startTime"]}).then(([d])=>({id:d.id,url:d.url,start:d.startTime}))',
        );
        assert.equal(recent.url, redirected);
        assert.equal(recent.start, a.startTime);
        await ui.evaluate("chrome.downloads.erase({id:" + recent.id + "})");
        await refuse("downloads", args, "stale_result");
        assert.equal((await list()).items.length, 1);
        await ui.toggle("downloadRecords", false);
        await ui.close();
        await call(s, "close_session");
      });
    }

    for (const browser of ["chrome", "firefox"]) {
      await step(browser + " pages through a frozen report in the selected frame", async () => {
        const session = "report-" + browser;
        const read = (action, args) => call(session, action, args, browser);
        const extract = (args) => read("extract", args);
        const reject = async (args, code) => {
          const response = await command(session, "extract", args, browser);
          assert.equal(response.error?.code, code, JSON.stringify(response));
        };
        const url = site.url + "report";
        const batch = await command(
          session,
          "batch",
          {
            steps: [
              { action: "navigate", args: { url } },
              { action: "extract", args: { type: "tables", external: true } },
            ],
          },
          browser,
        );
        assert.equal(batch.error?.code, "invalid_args");
        assert.deepEqual((await read("list_tabs")).tabs, []);
        await read("navigate", { url });
        const root = { selector: "article" };
        const outline = await extract({ ...root, type: "outline" });
        assert.deepEqual(
          outline.items.map((h) => [h.level, h.text]),
          [
            [1, "果樹"],
            [3, "Plots"],
            [3, "Plots"],
          ],
        );
        await reject({ type: "links", selector: "h3" }, "ambiguous_selector");
        await reject({ type: "links", selector: "aside" }, "element_missing");
        const args = { type: "links", ...root, external: true, limit: 1 };
        const first = await extract(args);
        assert.equal(first.items[0].href, "https://docs.example.org/files/a");
        assert.equal(first.items[0].heading, "Plots");
        const cursor = { cursor: first.nextCursor };
        assert.ok(cursor.cursor);
        await reject({ ...cursor, type: "links" }, "invalid_args");
        await read("click", { selector: "#rewrite" });
        const second = await extract(cursor);
        assert.equal(second.items[0].text, "Second");
        assert.equal(second.complete, true);
        assert.equal(second.nextCursor, null);
        assert.deepEqual(await extract(cursor), second);
        assert.equal((await extract({ ...args, limit: 10 })).items[1].text, "Changed");
        await reject(cursor, "stale_cursor");
        const table = await extract({ ...root, type: "tables", limit: 2 });
        const more = await extract({ cursor: table.nextCursor });
        assert.equal(more.items[0].row, 2);
        assert.equal(more.items[0].spans[0].row, 1);
        assert.equal(more.items[0].headers[0].cells[0].text, "Tree");
        assert.equal(more.items[1].tableId, 1);
        assert.equal(more.items[0].cells[0].text, "");
        const sections = await extract({ selector: "#sections", type: "tables", limit: 2 });
        const middle = await extract({ cursor: sections.nextCursor });
        const end = await extract({ cursor: middle.nextCursor });
        assert.deepEqual(middle.items[1].spans, []);
        assert.deepEqual(
          middle.items[0].spans.map((s) => [s.cell.text, s.cell.rowSpan, s.row, s.until]),
          [
            ["North", 0, 1, 3],
            ["Apple", 8, 1, 3],
          ],
        );
        assert.deepEqual(
          end.items[0].spans.map((s) => s.cell.text),
          ["South"],
        );
        assert.equal(end.items[1].group, "tfoot");
        assert.deepEqual(end.items[1].spans, []);
        assert.equal(end.items[1].headers[0].cells[0].text, "Area");
        assert.equal(end.complete, true);
        const body = await extract({ selector: "#sections tbody:first-of-type", type: "tables" });
        assert.deepEqual(
          body.items.map((row) => row.cells.map((cell) => cell.text)),
          [["North", "Apple", "1"], ["2"]],
        );
        assert.ok(body.items.every((row) => row.caption === null && row.headers.length === 0));
        const single = await extract({
          selector: "#sections tbody:first-of-type tr:first-child",
          type: "tables",
        });
        assert.equal(single.items.length, 1);
        assert.deepEqual(
          single.items[0].cells.map((cell) => cell.text),
          ["North", "Apple", "1"],
        );
        const huge = await extract({ selector: "#big", type: "tables" });
        assert.equal(huge.complete, false);
        assert.equal(huge.nextCursor, null);
        assert.equal(huge.warnings[0].code, "row_too_large");
        const scan = await extract({ selector: "#long", type: "links" });
        assert.equal(scan.warnings[0].code, "scan_limit");
        const code = await extract({ ...root, type: "code_blocks" });
        assert.equal(code.items[0].text, "x  y");
        const data = await extract({ selector: "head", type: "structured_data" });
        assert.equal(data.items[0].error, "invalid_block");
        assert.equal(data.items[1].data.name, "Report");
        const citation = await extract({ selector: "head", type: "citation" });
        assert.deepEqual(
          citation.items.filter((f) => f.field === "date").map((f) => f.value),
          ["2022", "2023"],
        );
        assert.equal(
          citation.items.some((f) => f.field === "author"),
          false,
        );
        assert.equal(
          (await extract({ type: "feeds", selector: "head" })).items[0].href,
          "https://docs.example.org/files/feed",
        );
        assert.equal(site.hits("/unvisited"), 0);
        const main = await extract(args);
        await read("frame", { selector: "#child" });
        await reject({ cursor: main.nextCursor }, "stale_cursor");
        assert.deepEqual((await extract({ type: "outline" })).items, []);
        const base = `http://localhost:${site.port}/library/`;
        const links = await extract({ type: "links", external: true });
        assert.deepEqual(
          links.items.map(({ text, href }) => [text, href]),
          [
            ["Index", base],
            ["Part", base + "#part"],
          ],
        );
        const meta = await extract({ type: "citation", selector: "head" });
        assert.equal(
          meta.items.find((row) => row.source === "canonical")?.value,
          new URL("../manual", base).href,
        );
        const feeds = await extract({ type: "feeds" });
        assert.equal(feeds.items[0]?.href, base + "changes");
        const images = await extract({ type: "images" });
        assert.equal(images.items.length, 1);
        const [chart] = images.items;
        assert.deepEqual([chart.alt, chart.width, chart.height], ["Chart", 42, 15]);
        assert.deepEqual((await extract({ type: "images", external: true })).items, []);
        await read("click", { selector: "#select-note" });
        await reject({ type: "selection" }, "selection_unavailable");
        for (const path of ["/library/", "/library/changes", "/manual", "/unvisited"])
          assert.equal(site.hits(path), 0, path);
        await read("frame", { cmd: "main" });
        const old = await extract(args);
        await read("navigate", { url: site.url + "next" });
        await reject({ cursor: old.nextCursor }, "stale_cursor");
        await call(session, "close_session");
      });
    }

    await step("scheduled visits compare a single element in each paired profile", async () => {
      const peers = await Promise.all(
        ["chrome", "firefox"].map(async (browser) => {
          const session = "notices-" + browser;
          const ui = await openSettings(browser);
          const read = (args) => call(session, "watch", args, browser);
          const error = async (args, code) => {
            const reply = await command(session, "watch", args, browser);
            assert.equal(reply.error?.code, code, JSON.stringify(reply));
          };
          const url = site.url + "notices";
          const { tabId } = await call(session, "navigate", { url }, browser);
          const setup = {
            cmd: "preview",
            url,
            selector: "main",
            ready: "h1",
            intervalMinutes: 15,
            retention: 2,
          };
          await error(setup, "needs_permission");
          await ui.toggle("pageWatch", true);
          await error({ ...setup, intervalMinutes: 10 }, "invalid_args");
          await error({ ...setup, url: site.url }, "needs_review");
          await error({ ...setup, selector: "#loading" }, "needs_review");
          await error({ ...setup, ready: "#loading" }, "needs_review");
          await error({ ...setup, selector: "#hidden" }, "needs_review");
          await error({ ...setup, selector: "#note-editor" }, "needs_review");
          await error({ ...setup, selector: "#feedback" }, "needs_review");
          const { previewId } = await read(setup);
          const add = { cmd: "add", previewId };
          await error(add, "approval_required");
          await ui.visible("#approve-watch");
          if (browser === "chrome")
            await ui.page.locator("#watch-review").screenshot({ path: "dist/qa/watch.png" });
          await ui.click("#approve-watch");
          await ui.visible("#watch-review [role=status]");
          const { id } = await read(add);
          const query = (cmd, extra = {}) => read({ cmd, id, ...extra });
          const list = async () => (await read({ cmd: "list" })).items[0];
          // Move the next due time into the past to exercise resume after sleep.
          const due = () =>
            ui.evaluate(
              'chrome.storage.local.get("pageSchedules").then(({pageSchedules})=>{pageSchedules.items[0].next=Date.now()-3600000;return chrome.storage.local.set({pageSchedules})})',
            );
          const waitFor = async (n, watchId = id) =>
            until(
              async () => {
                const history = await query("history", { id: watchId });
                if (history.attempts.length < n) await delay(500);
                return history.attempts.length >= n && history;
              },
              browser + " scheduled attempt " + n,
              40000,
            );
          return { ui, session, id, tabId, waitFor, due, list, query, read, setup };
        }),
      );
      const both = (fn) => Promise.all(peers.map(fn));
      await both(async (p) => {
        const first = await p.waitFor(1);
        assert.equal(first.versions.length, 1, JSON.stringify(first));
        assert.deepEqual((await p.query("events")).items, []);
      });
      await both((p) => p.due());
      await both(async (p) => {
        const unchanged = await p.waitFor(2);
        assert.equal(unchanged.versions.length, 1);
        assert.equal(unchanged.attempts[1].status, "ok");
      });
      site.updateNotice("Paused notice");
      const release = site.holdNotices();
      try {
        await both((p) => p.due());
        await until(() => site.hits("/notices") === 8, "both pending visits", 40000);
        await both(async (p) => {
          assert.equal((await p.query("pause")).state, "paused");
          assert.equal((await p.read({ cmd: "list" })).cleanupPending, true);
          const res = await command(p.session, "watch", { cmd: "resume", id: p.id });
          assert.equal(res.error?.code, "needs_review");
        });
      } finally {
        release();
      }
      await both(async (p) => {
        await until(
          async () => !(await p.read({ cmd: "list" })).cleanupPending,
          "close the paused visit",
        );
        assert.equal((await p.list()).revision, 1);
        assert.deepEqual((await p.query("events")).items, []);
        assert.equal((await p.query("resume")).state, "active");
      });
      site.updateNotice("New notice");
      await both((p) => p.due());
      await both(async (p) => {
        await p.waitFor(3);
        assert.equal((await p.list()).revision, 2);
        const events = await p.query("events");
        assert.deepEqual(events.items, [{ revision: 2, available: true }]);
        assert.deepEqual(await p.query("events"), events);
        const diff = await p.query("diff", { fromRevision: 1, toRevision: 2 });
        assert.deepEqual(diff.added, ["New notice"]);
        assert.equal((await p.query("ack", { revision: 2 })).pending, 0);
      });
      site.updateNotice("");
      await both((p) => p.due());
      await both(async (p) => {
        await p.waitFor(4);
        const watch = await p.list();
        assert.equal(watch.state, "paused");
        assert.equal(watch.reason, "needs_review");
        assert.equal(watch.revision, 2);
        assert.equal((await p.query("pause")).reason, "needs_review");
        assert.equal(
          (await command(p.session, "watch", { cmd: "resume", id: p.id })).error.code,
          "needs_review",
        );
        await p.query("remove");
        const status = await p.read({ cmd: "list" });
        assert.deepEqual(status.items, []);
        assert.equal(status.cleanupPending, false);
      });
      const approvals = await both(async (p) => {
        const { previewId } = await p.read(p.setup);
        await p.ui.visible("#approve-watch");
        await p.ui.click("#approve-watch");
        await p.ui.visible("#watch-review [role=status]");
        return previewId;
      });
      // The page changes after both approvals but before the first scheduled visit.
      site.updateNotice('Upcoming <span contenteditable="plaintext-only">Draft</span>');
      await both(async (p, i) => {
        const { id } = await p.read({ cmd: "add", previewId: approvals[i] });
        const { versions } = await p.waitFor(1, id);
        const check = await p.list();
        assert.equal(check.state, "paused");
        assert.equal(check.reason, "needs_review");
        assert.equal(check.revision, 0);
        assert.deepEqual(versions, []);
        assert.deepEqual((await p.read({ cmd: "events", id })).items, []);
        await p.read({ cmd: "remove", id });
        assert.deepEqual(
          (await call(p.session, "list_tabs")).tabs.map((t) => t.tabId),
          [p.tabId],
        );
        await p.ui.toggle("pageWatch", false);
        await p.ui.close();
        await call(p.session, "close_session");
      });
      assert.equal(site.hits("/notices"), 14);
    });

    await step("compare clipped controls in wide and narrow frames across browsers", async () => {
      const { compareDiagnostics } = await import("../dist/sdk.mjs");
      const captures = [];
      for (const browser of ["chrome", "firefox"]) {
        const session = "layout-" + browser;
        const read = (action, args) => call(session, action, args, browser);
        await read("navigate", { url: site.url + "layouts" });
        for (const view of ["wide", "narrow", "other"]) {
          await read("frame", { selector: "#" + view });
          const row = await read("diagnose", {
            selector: "#buy",
            marker: "h1",
            checks: ["layout", "styles", "accessibility", "fonts", "performance"],
          });
          assert.equal(row.viewport.width, view === "narrow" ? 360 : 760);
          assert.equal(row.frame, "frame_boundary");
          assert.equal(row.ready, true);
          assert.equal(row.accessibility.hasName, true);
          assert.equal(row.fonts.rendered, "unavailable");
          assert.equal(row.performance.state, "observed");
          assert.equal(row.styles.display, "inline-block");
          assert.equal(row.layout.viewportFraction, 1);
          assert.equal(row.layout.transformed, false);
          assert.equal(row.layout.visibleFraction, view === "narrow" ? 0 : 1);
          if (view === "narrow") assert.deepEqual(row.layout.clippedBy, ["section"]);
          else
            assert.ok(
              row.layout.samples.length === 3 &&
                row.layout.samples.every((p) => p.hit === "i" && !p.within),
            );
          assert.ok(!JSON.stringify(row).includes("Order"));
          const box = await read("diagnose", { selector: "#shell", marker: "#shell" });
          assert.equal(box.layout.hidden, false);
          assert.equal(box.layout.visibleFraction, 1);
          assert.equal(box.layout.samples.length, 3);
          assert.ok(box.layout.samples.every((point) => point.within && point.hit === "div"));
          assert.equal(box.ready, false);
          assert.equal(box.markerKey, null);
          assert.equal(compareDiagnostics(box, box).reason, "marker_missing");
          const inside = await read("diagnose", { selector: "#inside" });
          assert.equal(inside.layout.hidden, true);
          assert.deepEqual(inside.layout.samples, []);
          const coupon = await read("diagnose", { selector: "#coupon" });
          assert.equal(coupon.layout.transformed, true);
          assert.equal(coupon.layout.rect.width, 60);
          assert.equal(coupon.layout.rect.height, 36);
          assert.equal(coupon.layout.viewportFraction, 1);
          assert.equal(coupon.layout.visibleFraction, 0.25);
          assert.deepEqual(coupon.layout.clippedBy, ["div"]);
          assert.equal(coupon.layout.samples.length, 3);
          assert.ok(coupon.layout.samples.every((point) => point.within));
          const field = await read("diagnose", { selector: "input:not([id])" });
          assert.equal(field.accessibility.hasName, false);
          const namedInput = await read("diagnose", { selector: "#named-input" });
          assert.equal(namedInput.accessibility.hasName, true);
          assert.equal(compareDiagnostics(field, field).reason, "marker_missing");
          for (const [args, code] of [
            [{ selector: "*" }, "ambiguous_selector"],
            [{ selector: "#buy", properties: ["background-image"] }, "invalid_args"],
          ]) {
            const response = await command(session, "diagnose", args, browser);
            assert.equal(response.error?.code, code, JSON.stringify(response));
          }
          captures.push(row);
          await read("frame", { cmd: "main" });
        }
        await call(session, "close_session");
      }
      assert.equal(compareDiagnostics(captures[0], captures[1]).comparable, true);
      assert.equal(compareDiagnostics(captures[0], captures[3]).comparable, true);
      assert.equal(compareDiagnostics(captures[0], captures[2]).reason, "page_changed");
    });

    if (process.platform !== "win32")
      for (const browser of ["chrome", "firefox"]) {
        await step(browser + " repairs only a reviewed missing file bookmark", async () => {
          const ui = await openSettings(browser);
          const session = "manuals-" + browser;
          const read = (args) => call(session, "local_bookmarks", args, browser);
          const reject = async (args, code) => {
            const r = await command(session, "local_bookmarks", args, browser);
            assert.equal(r.error?.code, code);
          };
          if (browser === "firefox") await ui.toggle("bookmarks", true);
          await ui.toggle("editBookmarks", true);
          const root = await realpath(dir);
          const source = join(root, "old-" + browser);
          const search = join(root, "archive-" + browser);
          const name = "手册 100% #1 %2F.pdf";
          await mkdir(source);
          await mkdir(search);
          const fragment = "#page=7&part=one%2Ftwo%20%23x";
          const old = pathToFileURL(join(source, name)).href + fragment;
          const encoded = pathToFileURL(source).href + "%2F" + encodeURIComponent(name);
          const api = browser === "chrome" ? "chrome" : "browser";
          const { folderId, id, shelfId, otherId } = await ui.evaluate(`(async()=>{
 const b=${api}.bookmarks;
 const root=(await b.getTree())[0].children.find(n=>!n.unmodifiable&&!n.url);
 const shelf=await b.create({parentId:root.id,title:"Shelf"});
 const other=await b.create({parentId:root.id,title:"Shelf"});
 const folder=await b.create({parentId:shelf.id,title:"Library"});
 const link=await b.create({parentId:folder.id,title:"Manual",url:${JSON.stringify(old)}});
 await b.create({parentId:folder.id,title:"Encoded separator",url:${JSON.stringify(encoded)}});
 return {folderId:folder.id,id:link.id,shelfId:shelf.id,otherId:other.id};
 })()`);
          const saved = () =>
            ui.evaluate(`${api}.bookmarks.get(${JSON.stringify(id)}).then(rows=>rows[0].url)`);
          const prepare = { cmd: "prepare", folderId };
          await reject(prepare, "needs_permission");
          await ui.toggle("localFiles", true);
          const filePending = (expected) =>
            until(
              async () =>
                (await ui.evaluate("!!document.querySelector('[data-queue-kind=file]')")) ===
                expected,
              browser + " file decision pending: " + expected,
            );
          let captureHeading = browser === "chrome";
          const inspect = async (candidateCount = 2) => {
            const { inspectionId } = await read(prepare);
            const req = { cmd: "inspect", inspectionId };
            await reject(req, "approval_required");
            await ui.visible("#file-source");
            await filePending(true);
            if (captureHeading) {
              await ui.page
                .locator("#file-review h2")
                .screenshot({ path: "dist/qa/file-folder.png" });
              captureHeading = false;
            }
            const path = await ui.evaluate(
              'document.querySelector("#file-review bdi").textContent',
            );
            assert.ok(path.endsWith("Shelf / Library · ID " + folderId), path);
            await ui.evaluate(
              `(()=>{document.querySelector("#file-source").value=${JSON.stringify(source)};document.querySelector("#file-search").value=${JSON.stringify(search)};return true})()`,
            );
            await ui.click("#file-grant");
            await ui.visible("#file-ready");
            await filePending(false);
            const report = await read(req);
            await ui.visible("#file-review:not(:has(#file-ready))");
            await filePending(candidateCount > 0);
            assert.equal(JSON.stringify(report).includes("file:"), false);
            assert.equal(JSON.stringify(report).includes(root), false);
            assert.equal(report.partial, false);
            assert.equal(report.items.length, 2);
            assert.equal(report.items[1].status, "unsupported");
            assert.deepEqual(report.items[1].candidates, []);
            const item = report.items[0];
            assert.equal(item.status, "missing");
            assert.equal(item.candidates.length, candidateCount);
            return { inspectionId, item };
          };
          const choose = async () => {
            const { inspectionId, item } = await inspect();
            const ids = {
              inspectionId,
              bookmarkId: item.bookmarkId,
              candidateId: item.candidates[0].candidateId,
            };
            await reject({ ...ids, cmd: "preview", candidateId: "stale" }, "stale_preview");
            await reject({ ...ids, cmd: "preview" }, "approval_required");
            await ui.click("#file-choice-" + ids.candidateId);
            await ui.visible("#file-chosen");
            await filePending(false);
            assert.deepEqual(await read({ cmd: "selection", inspectionId }), ids);
            await read({ ...ids, cmd: "preview" });
            await filePending(true);
            const apply = { ...ids, cmd: "apply" };
            await reject(apply, "approval_required");
            await ui.click("#file-approve");
            await ui.visible("#file-approved");
            await filePending(false);
            return apply;
          };
          await inspect(0);
          await ui.click("#file-cancel");
          for (const version of ["A", "B"]) {
            await mkdir(join(search, version));
            await writeFile(join(search, version, name), version);
          }
          const first = await choose();
          await writeFile(join(source, name), "restored");
          await reject(first, "stale_preview");
          assert.ok((await saved()) === old);
          await rename(join(source, name), join(source, "restored.pdf"));
          const second = await choose();
          await reject(first, "stale_preview");
          for (const version of ["A", "B"]) await writeFile(join(search, version, name), "changed");
          await reject(second, "stale_preview");
          assert.ok((await saved()) === old);
          const third = await choose();
          await ui.click("#file-cancel");
          await reject(third, "stale_preview");
          const moved = await choose();
          const moveFolder = (parentId) =>
            ui.evaluate(
              `${api}.bookmarks.move(${JSON.stringify(folderId)},{parentId:${JSON.stringify(parentId)}}).then(()=>true)`,
            );
          await moveFolder(otherId);
          const priorBackup = () =>
            ui.evaluate(
              `${api}.storage.local.get("fileBackup").then(value=>value.fileBackup?.at ?? null)`,
            );
          const beforeMove = await priorBackup();
          await reject(moved, "stale_preview");
          assert.equal(await priorBackup(), beforeMove);
          await until(
            () => ui.evaluate('!document.querySelector("#file-review")'),
            "close the review after the bookmark folder moves",
          );
          await moveFolder(shelfId);
          await reject(moved, "stale_preview");
          assert.equal(await saved(), old);
          // The same profile can replace a report more often than the daemon's
          // limit on simultaneous inspections across profiles.
          let prior;
          for (let i = 0; i < 17; i++) {
            const { inspectionId } = await inspect();
            if (prior) await reject({ cmd: "selection", inspectionId: prior }, "stale_preview");
            prior = inspectionId;
          }
          const revoked = await choose();
          await ui.toggle("localFiles", false);
          await until(
            () => ui.evaluate('!document.querySelector("#file-review")'),
            "withdraw directory review",
          );
          await ui.toggle("localFiles", true);
          await reject(revoked, "stale_preview");
          assert.equal(await saved(), old);
          const unavailable = await choose();
          const offline = source + "-offline";
          await rename(source, offline);
          await reject(unavailable, "stale_preview");
          assert.equal(await saved(), old);
          await rename(offline, source);
          const last = await choose();
          await ui.evaluate(
            `${api}.bookmarks.create({parentId:${JSON.stringify(otherId)},title:"Unrelated",url:${JSON.stringify(site.url + "new-note")}}).then(()=>true)`,
          );
          const result = await read(last);
          assert.equal(result.state, "address_verified");
          assert.equal(result.opened, false);
          const target = await saved();
          assert.ok(
            ["A", "B"].some((v) => target === pathToFileURL(join(search, v, name)).href + fragment),
          );
          await reject(last, "stale_preview");
          await ui.toggle("localFiles", false);
          await ui.toggle("editBookmarks", false);
          if (browser === "firefox") await ui.toggle("bookmarks", false);
          await call(session, "close_session");
          await ui.close();
        });
      }

    await step(
      "compare approved bookmark folders in both directions and revoke a report",
      async () => {
        const profiles = await (await daemon.get("/profiles")).json();
        const urls = ["one?edition=1#section", "two", "three"].map((s) => site.url + s);
        const sides = [];
        for (const browser of ["chrome", "firefox"]) {
          const ui = await openSettings(browser);
          if (browser === "firefox") await ui.toggle("bookmarks", true);
          const api = browser === "firefox" ? "browser" : "chrome";
          const profile = profiles.find((p) => p.browser === browser);
          const extra = browser === "chrome" ? "chrome://settings/" : site.url + "personal";
          const { folder, builtIn } = await ui.evaluate(`(async()=>{
 const b=${api}.bookmarks;
 const root=(await b.getTree())[0].children.find(n=>!n.unmodifiable&&!n.url);
 const folder=await b.create({parentId:root.id,title:"Reading"});
 const urls=${JSON.stringify([...urls, extra])};
 for(const [i,url] of urls.entries())await b.create({parentId:folder.id,url,title:i===2?${JSON.stringify(browser)}:String(i)});
 return {folder:folder.id,builtIn:root.id};
 })()`);
          const tree = () =>
            ui.evaluate(
              `${api}.bookmarks.getSubTree(${JSON.stringify(folder)}).then(rows=>JSON.stringify(rows[0].children.map(n=>[n.id,n.title,n.url])))`,
            );
          const session = "migration-" + browser;
          const invoke = (args) => command(session, "migration", args, browser);
          const read = (args) => call(session, "migration", args, browser);
          const approve = async (useMatches) => {
            await ui.visible('[data-queue-kind="migration"]');
            if (useMatches) {
              await ui.visible("#compare-sync:not(:checked)");
              await ui.visible("#approve-comparison:disabled");
              if (browser === "chrome") {
                await ui.page
                  .locator("#migration-review")
                  .screenshot({ path: "dist/qa/migration.png" });
              }
              await ui.click("#compare-sync");
              await ui.visible("#approve-comparison:enabled");
              await ui.click("#compare-sync");
              await ui.visible("#approve-comparison:disabled");
              await ui.click("#compare-sync");
            }
            await ui.click("#approve-comparison:enabled");
            await ui.visible("#comparison-ready");
            await until(
              () => ui.evaluate("!document.querySelector('[data-queue-kind=\"migration\"]')"),
              "approved comparison left the queue",
            );
            assert.equal(
              await ui.evaluate(
                'chrome.storage.session.get("migrationApproved").then(r=>r.migrationApproved.useMatches)',
              ),
              Boolean(useMatches),
            );
          };
          const pair = (other) => ({
            cmd: "compare",
            categories: ["bookmarks"],
            source: profile.id,
            destination: other.profile.id,
            folders: [{ from: folder, to: other.folder }],
          });
          sides.push({
            ui,
            browser,
            api,
            folder,
            builtIn,
            profile,
            session,
            tree,
            invoke,
            read,
            approve,
            pair,
          });
        }
        const [left, right] = sides;
        const start = left.pair(right);
        assert.equal((await left.invoke(start)).error.code, "needs_permission");
        for (const s of sides) await s.ui.toggle("migration", true);
        assert.equal((await left.invoke(left.pair(left))).error.code, "invalid_args");
        for (const [a, b] of [sides, sides.toReversed()]) {
          for (const folders of [
            [{ from: a.builtIn, to: b.folder }],
            [{ from: a.folder, to: b.builtIn }],
          ]) {
            const reply = await a.invoke({ ...a.pair(b), folders });
            assert.equal(
              reply.error?.code,
              "invalid_args",
              a.browser + " to " + b.browser + ": " + JSON.stringify(reply),
            );
            for (const side of sides) {
              const pending = await side.ui.evaluate(
                `${side.api}.storage.session.get("migrationReview").then(r=>Boolean(r.migrationReview))`,
              );
              assert.equal(pending, false);
            }
          }
        }
        const countTabs = async () => [
          context.pages().length,
          (await firefox.send("browsingContext.getTree", { maxDepth: 0 })).contexts.length,
        ];
        const tabsBefore = await countTabs();
        const snapshot = await Promise.all(sides.map((s) => s.tree()));
        const compare = async (a, b, selection = a.pair(b)) => {
          const { reportId } = await a.read(selection);
          if (selection === start)
            await left.ui.page
              .locator("#migration-review")
              .screenshot({ path: "dist/qa/migration-folders.png" });
          const req = { cmd: "page", reportId };
          await a.approve(!!selection.pairId);
          assert.equal((await a.invoke(req)).error.code, "approval_required");
          await b.approve(!!selection.pairId);
          const result = await a.read(req);
          assert.equal(JSON.stringify(result).includes("edition"), false);
          assert.equal(JSON.stringify(result).includes(site.url), false);
          return { result, req };
        };
        const forward = await compare(left, right, start);
        assert.equal(forward.result.coverage, "complete");
        assert.deepEqual(forward.result.totals, {
          matched: 2,
          different: 1,
          incompatible: 1,
          unresolved: 0,
          missing: 0,
          destinationOnly: 1,
          destinationUnresolved: 0,
        });
        assert.deepEqual(forward.result.items[2].fields, ["title"]);
        await left.read({ ...forward.req, cmd: "cancel" });
        const reverse = await compare(right, left);
        assert.equal(reverse.result.totals.missing, 1);
        assert.equal(reverse.result.totals.matched, 2);
        await right.read({ ...reverse.req, cmd: "cancel" });
        assert.deepEqual(await Promise.all(sides.map((s) => s.tree())), snapshot);
        assert.deepEqual(await countTabs(), tabsBefore);
        for (const s of sides)
          await s.ui.evaluate(`(async()=>{
 const b=${s.api}.bookmarks;
 const parentId=${JSON.stringify(s.folder)};
 for(let i=0;i<600;i++)await b.create({parentId,title:"Topic "+i,url:${JSON.stringify(site.url)}+"topic/"+i});
 await b.create({parentId,title:"Duplicate",url:${JSON.stringify(urls[0])}});
 return true;
 })()`);
        const { result, req } = await compare(left, right);
        assert.equal(result.totals.unresolved, 2);
        assert.equal(result.totals.destinationUnresolved, 2);
        assert.equal(result.next, 50);
        await right.ui.evaluate(
          `${right.api}.bookmarks.create({parentId:${JSON.stringify(right.folder)},title:"Late",url:${JSON.stringify(site.url + "late")}}).then(()=>true)`,
        );
        const page = { ...req, offset: result.next };
        const all = [...result.items];
        let offset = result.next;
        while (offset !== undefined) {
          assert.equal(offset, all.length);
          const next = await left.read({ ...req, offset });
          assert.equal(next.sourceCount, 605);
          assert.equal(next.destinationCount, 605);
          assert.ok(next.items.length > 0 && next.items.length <= 50);
          all.push(...next.items);
          offset = next.next;
        }
        assert.equal(all.length, 608);
        for (const key of ["from", "to"]) {
          const ids = all.map((item) => item[key]).filter(Boolean);
          assert.equal(ids.length, 605);
          assert.equal(new Set(ids).size, 605);
        }
        await right.ui.click("#stop-comparison");
        await until(
          () => right.ui.evaluate('!document.querySelector("#migration-review")'),
          "destination withdrew consent",
        );
        assert.equal((await left.invoke(page)).error.code, "stale_ref");
        const nested = await Promise.all(
          sides.map((s) =>
            s.ui.evaluate(`(async()=>{
 const b=${s.api}.bookmarks;
 const parentId=${JSON.stringify(s.folder)};
 const shelf=await b.create({parentId,title:"Shelf"});
 const twin=await b.create({parentId,title:"Shelf"});
 const project=await b.create({parentId:shelf.id,title:"Project"});
 for(const title of ["Notes","Notes","Manuals"]){
   const folder=await b.create({parentId:project.id,title});
   await b.create({parentId:folder.id,title:"Chapter",url:${JSON.stringify(urls[0])}});
 }
 return {folder:project.id,twin:twin.id};
 })()`),
          ),
        );
        const scope = { ...start, folders: [{ from: nested[0].folder, to: nested[1].folder }] };
        const branches = () =>
          Promise.all(
            sides.map((s, i) =>
              s.ui.evaluate(
                `${s.api}.bookmarks.getSubTree(${JSON.stringify(nested[i].folder)}).then(rows=>JSON.stringify(rows[0]))`,
              ),
            ),
          );
        const before = await branches();
        const pair = await compare(left, right, scope);
        assert.equal(pair.result.totals.matched, 2);
        assert.equal(pair.result.totals.unresolved, 4);
        assert.equal(pair.result.totals.destinationUnresolved, 4);
        assert.deepEqual(await branches(), before);
        const labels = await Promise.all(
          sides.map((s) =>
            s.ui.evaluate('document.querySelector("#migration-review").textContent'),
          ),
        );
        await right.ui.evaluate(
          `${right.api}.bookmarks.move(${JSON.stringify(nested[1].folder)},{parentId:${JSON.stringify(nested[1].twin)}}).then(()=>true)`,
        );
        assert.equal((await left.invoke(pair.req)).error?.code, "stale_ref");
        for (const [i, label] of labels.entries()) {
          assert.ok(label.includes(" · ID " + nested[i].folder));
          for (const s of sides)
            assert.ok(label.includes(s.profile.alias + " (" + s.profile.id + ")"));
        }
        const revoked = await compare(left, right, scope);
        await right.ui.toggle("migration", false);
        await until(
          () => right.ui.evaluate('!document.querySelector("#migration-review")'),
          "close the report on permission change",
        );
        await right.ui.toggle("migration", true);
        assert.equal((await left.invoke(revoked.req)).error?.code, "stale_ref");
        const renamed = await compare(left, right, scope);
        await cli("profiles", "rename", right.profile.id, "library");
        assert.equal((await left.invoke(renamed.req)).error?.code, "stale_ref");
        await cli("profiles", "rename", right.profile.id, right.profile.alias);
        const kept = { chrome: "compare-" + "A".repeat(26), firefox: "compare-" + "B".repeat(26) };
        const sample = (s) => site.url + "check-destination-" + s.browser;
        for (const side of sides) {
          await call(kept[side.browser], "list_tabs", {}, side.browser);
          await call("guide-" + side.browser, "navigate", { url: sample(side) }, side.browser);
        }
        const sessions = () =>
          Promise.all(
            sides.map((s) =>
              s.ui.evaluate(
                'chrome.storage.session.get("sessions").then(({sessions})=>JSON.stringify(Object.entries(sessions).map(([name,task])=>[name,task.generation]).sort()))',
              ),
            ),
          );
        const retained = await sessions();
        for (const [source, target, pause, from, to] of [
          [left, right, pauseFirefox, nested[0].folder, nested[1].folder],
          [right, left, pauseChrome, nested[1].folder, nested[0].folder],
        ]) {
          const request = { ...source.pair(target), folders: [{ from, to }] };
          const pending = await compare(source, target, request);
          const ui = target.ui;
          const tab = await ui.evaluate(
            `chrome.tabs.query({}).then(tabs=>tabs.find(t=>t.url===${JSON.stringify(sample(target))}).id)`,
          );
          await ui.click("#inbox-tabs");
          await ui.click('[data-inbox-tab="' + tab + '"]');
          await ui.click("#inbox-preview");
          await ui.visible("#inbox-destination");
          const choices = await ui.evaluate(
            'JSON.stringify(Array.from(document.querySelector("#inbox-destination").options,o=>o.value).filter(name=>name.startsWith("compare-")))',
          );
          assert.deepEqual(JSON.parse(choices), [kept[target.browser]]);
          const receiver = kept[target.browser];
          await ui.evaluate(
            `(()=>{const select=document.querySelector("#inbox-destination");select.value=${JSON.stringify(receiver)};select.dispatchEvent(new Event("change",{bubbles:true}))})()`,
          );
          await ui.click("#inbox-send:enabled");
          await ui.visible("#inbox-tabs");
          const { items } = await call(receiver, "inbox", { cmd: "list" });
          assert.equal(items.length, 1);
          const item = await call(receiver, "inbox", { cmd: "get", id: items[0].id });
          assert.equal(item.source, sample(target));
          await call(receiver, "inbox", { cmd: "ack", id: items[0].id });
          await pause(true);
          await browsersAre([source.browser], "comparison target offline");
          await until(
            () => source.ui.evaluate('!document.querySelector("#migration-review")'),
            "retire the report without waiting for another page request",
          );
          assert.equal((await source.invoke(pending.req)).error?.code, "stale_ref");
          await pause(false);
          await browsersAre(["chrome", "firefox"], "comparison target reconnected");
          assert.equal((await source.invoke(pending.req)).error?.code, "stale_ref");
          assert.deepEqual(
            await sessions(),
            retained,
            "the temporary comparison must end on reconnect",
          );
          await until(
            () => target.ui.evaluate('!document.querySelector("#migration-review")'),
            "retire approval after reconnect",
          );
          const fresh = await compare(source, target, request);
          assert.equal(fresh.result.totals.matched, 2);
          const pauseSource = source === left ? pauseChrome : pauseFirefox;
          await pauseSource(true);
          await browsersAre([target.browser], "comparison source offline");
          await until(
            () => target.ui.evaluate('!document.querySelector("#migration-review")'),
            "retire the destination review on source disconnect",
          );
          await pauseSource(false);
          await browsersAre(["chrome", "firefox"], "comparison source reconnected");
          assert.equal((await source.invoke(fresh.req)).error?.code, "stale_ref");
          assert.deepEqual(await sessions(), retained);
        }
        for (const side of sides) {
          await call("guide-" + side.browser, "close_session");
          await call(kept[side.browser], "close_session");
        }
        await left.ui.evaluate(`(async()=>{
 const b=${left.api}.bookmarks;
 let parentId=${JSON.stringify(nested[0].folder)};
 for(let i=0;i<65;i++)parentId=(await b.create({parentId,title:"Level "+i})).id;
 return true;
 })()`);
        const incomplete = await compare(left, right, scope);
        assert.equal(incomplete.result.coverage, "incomplete");
        assert.deepEqual(incomplete.result.partial, [true, false]);
        assert.equal(incomplete.result.totals, null);
        assert.deepEqual(incomplete.result.items, []);
        await left.read({ ...incomplete.req, cmd: "cancel" });
        const shelves = [];
        for (const side of sides) {
          await side.ui.toggle("editBookmarks", true);
          await side.ui.toggle("syncBookmarks", true);
          shelves.push(
            await side.ui.evaluate(`(async()=>{
 const b=${side.api}.bookmarks;
 const shelf=await b.create({parentId:${JSON.stringify(side.folder)},title:"Guides"});
 const guide=await b.create({parentId:shelf.id,title:"Guide",url:${JSON.stringify(urls[0])}});
 return {folder:shelf.id,guide:guide.id};
 })()`),
          );
        }
        const sync = (args) => call(left.session, "bookmarks", args, left.browser);
        const proposal = {
          cmd: "sync_preview",
          parentId: shelves[0].folder,
          peerProfile: right.profile.id,
          peerFolderId: shelves[1].folder,
        };
        // The same task can have a pending sync and a read-only comparison.
        const reviews = async (side) =>
          JSON.parse(
            await side.ui.evaluate(`(async()=>{
 const {sessions, bookmarkReview, migrationReview} = await chrome.storage.session.get(["sessions","bookmarkReview","migrationReview"]);
 return JSON.stringify({
   sync: Boolean(bookmarkReview),
   comparison: Boolean(migrationReview),
   temporary: Object.values(sessions).filter(task=>task.temporary).length
 });
})()`),
          );
        const draft = await sync(proposal);
        const report = await left.read({
          ...start,
          folders: [{ from: shelves[0].folder, to: shelves[1].folder }],
        });
        const concurrent = await right.invoke({
          ...right.pair(left),
          folders: [{ from: shelves[1].folder, to: shelves[0].folder }],
        });
        assert.equal(concurrent.error?.code, "busy");
        assert.deepEqual(await reviews(left), { sync: true, comparison: true, temporary: 0 });
        assert.deepEqual(await reviews(right), { sync: true, comparison: true, temporary: 2 });
        await call(left.session, "close_session");
        for (const side of sides) {
          assert.deepEqual(await reviews(side), { sync: false, comparison: false, temporary: 0 });
        }
        assert.equal(
          (await left.invoke({ cmd: "page", reportId: report.reportId })).error?.code,
          "stale_ref",
        );
        const prior = await command(
          left.session,
          "bookmarks",
          { cmd: "sync_apply", previewId: draft.previewId },
          left.browser,
        );
        assert.equal(prior.error?.code, "stale_preview");
        const plan = await sync(proposal);
        for (const side of sides) {
          await side.ui.click("#approve-bookmarks");
          await until(
            () =>
              side.ui.evaluate(
                'chrome.storage.session.get("bookmarkReview").then(r=>r.bookmarkReview?.approved)',
              ),
            "confirm matching links",
          );
        }
        const saved = await sync({ cmd: "sync_apply", previewId: plan.previewId });
        assert.equal(saved.state, "complete");
        for (const side of sides) {
          await side.ui.toggle("syncBookmarks", false);
          await side.ui.toggle("editBookmarks", false);
        }
        await right.ui.evaluate(
          `${right.api}.bookmarks.update(${JSON.stringify(shelves[1].guide)},{url:${JSON.stringify(site.url + "chapter#revision")}}).then(()=>true)`,
        );
        const from = shelves[0].folder,
          to = shelves[1].folder;
        const selection = { ...start, folders: [{ from, to }] };
        const plain = await compare(left, right, selection);
        assert.equal(plain.result.totals.missing, 1);
        assert.equal(plain.result.totals.destinationOnly, 1);
        await left.read({ ...plain.req, cmd: "cancel" });
        const wrong = await left.read({ ...start, pairId: saved.pairId });
        await left.approve(true);
        await right.approve(true);
        assert.equal(
          (await left.invoke({ cmd: "page", reportId: wrong.reportId })).error?.code,
          "stale_ref",
        );
        const copy = await right.ui.evaluate(
          `${right.api}.bookmarks.create({parentId:${JSON.stringify(to)},title:"Guide",url:${JSON.stringify(urls[0])}}).then(b=>b.id)`,
        );
        const readGuides = () =>
          Promise.all(
            sides.map((s, i) =>
              s.ui.evaluate(
                `${s.api}.bookmarks.getChildren(${JSON.stringify(shelves[i].folder)}).then(rows=>JSON.stringify(rows.map(n=>[n.id,n.title,n.url,n.index])))`,
              ),
            ),
          );
        const guidesBefore = await readGuides();
        const byAddress = await compare(left, right, selection);
        assert.equal(byAddress.result.items[0].to, copy);
        await left.read({ ...byAddress.req, cmd: "cancel" });
        const paired = { ...selection, pairId: saved.pairId };
        const known = await compare(left, right, paired);
        assert.deepEqual(known.result.items, [
          {
            from: shelves[0].guide,
            to: shelves[1].guide,
            state: "different",
            via: "sync",
            fields: ["url"],
          },
          { to: copy, state: "destinationOnly" },
        ]);
        await left.read({ ...known.req, cmd: "cancel" });
        const back = await compare(right, left, {
          ...right.pair(left),
          pairId: saved.pairId,
          folders: [{ from: to, to: from }],
        });
        assert.deepEqual(back.result.items, [
          {
            from: shelves[1].guide,
            to: shelves[0].guide,
            state: "different",
            via: "sync",
            fields: ["url"],
          },
          { from: copy, state: "missing" },
        ]);
        assert.deepEqual((await right.read(back.req)).items, back.result.items);
        assert.deepEqual(await readGuides(), guidesBefore);
        await sync({ cmd: "sync_forget", pairId: saved.pairId });
        assert.equal((await right.invoke(back.req)).error?.code, "stale_ref");
        assert.deepEqual(await countTabs(), tabsBefore);
        const closing = await left.read(start);
        await call(left.session, "close_session");
        await until(
          () => right.ui.evaluate('!document.querySelector("#migration-review")'),
          "temporary comparison closed",
        );
        assert.equal(
          (await left.invoke({ cmd: "page", reportId: closing.reportId })).error.code,
          "stale_ref",
        );
        for (const s of sides) {
          await s.ui.toggle("migration", false);
          if (s.browser === "firefox") await s.ui.toggle("bookmarks", false);
          if (s === right) await call(s.session, "close_session");
          await s.ui.close();
        }
      },
    );

    await step(
      "profile aliases survive a daemon restart with the original Chrome offline",
      async () => {
        const profiles = () => cli("profiles", "list");
        const first = (await profiles()).find((p) => p.browser === "chrome");
        assert.ok(first.connected);
        await cli("profiles", "rename", first.id, "research");
        const second = await launch(join(dir, "another-chrome"));
        try {
          const other = second.serviceWorkers()[0] ?? (await second.waitForEvent("serviceworker"));
          await other.evaluate(
            (token) => chrome.storage.local.set({ token, paused: false }),
            daemon.token,
          );
          await browsersAre(["chrome", "chrome", "firefox"], "two Chrome profiles");
          const otherProfile = (await profiles()).find(
            (p) => p.browser === "chrome" && p.id !== first.id,
          );
          await assert.rejects(cli("profiles", "rename", otherProfile.id, "research"));
          assert.equal((await command("unbound", "list_tabs")).error.code, "ambiguous_profile");
          assert.equal((await daemon.get("/json/list")).status, 409);
          assert.equal(
            (await cli("capabilities", "--profile", "research", "evaluate")).result.state,
            "available",
          );
          const url = site.url + "?paired=1";
          await cli("call", "--profile", "research", "paired", "navigate", JSON.stringify({ url }));
          await opensIn(url, "chrome");
          assert.equal(
            second.pages().some((page) => page.url() === url),
            false,
          );
          const conflict = await daemon.command({
            session: "paired",
            profile: otherProfile.id,
            action: "list_tabs",
          });
          assert.equal(conflict.error.code, "session_profile");
          await cli("profiles", "rename", first.id, "papers");
          await cli("profiles", "rename", otherProfile.id, "research");
          await pauseChrome(true);
          await browsersAre(["chrome", "firefox"], "original profile offline");
          await daemon.stop();
          await daemon.start();
          await browsersAre(["chrome", "firefox"], "restarted daemon");
          assert.equal((await command("paired", "list_tabs")).error.code, "browser_offline");
          assert.equal((await profiles()).find((p) => p.alias === "papers").id, first.id);
          await pauseChrome(false);
          await browsersAre(["chrome", "chrome", "firefox"], "original profile returned");
          assert.equal((await call("paired", "list_tabs")).tabs.length, 1);
          await call("paired", "close_session");
        } finally {
          await second.close();
        }
      },
    );
  },
);
