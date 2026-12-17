import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { firefoxAddonId, startFirefox } from "../scripts/firefox-bidi.mjs";
import { startDaemon, startSite, until } from "./fixtures/e2e-bridge.mjs";

const chromeBin = process.env.CHROME_BIN;

test(
  "one daemon routes sessions between Chrome and Firefox",
  { skip: !chromeBin || !process.env.FIREFOX_BIN, timeout: 240000 },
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
    const launch = (dir) =>
      chromium.launchPersistentContext(dir, {
        executablePath: chromeBin,
        headless: true,
        ignoreDefaultArgs: ["--disable-extensions"],
        args: [
          "--no-sandbox",
          "--no-proxy-server",
          ...(process.platform === "darwin" ? ["--disable-gpu"] : []),
          `--disable-extensions-except=${resolve("dist/extension")}`,
          `--load-extension=${resolve("dist/extension")}`,
        ],
      });
    const context = await launch(profile);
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

    await step(
      "profile aliases survive a daemon restart with the original Chrome offline",
      async () => {
        const cli = async (...args) => {
          const { stdout } = await promisify(execFile)(resolve("dist/omw"), args, {
            env: { ...process.env, OMW_HOME: join(dir, "home") },
          });
          return JSON.parse(stdout);
        };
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
