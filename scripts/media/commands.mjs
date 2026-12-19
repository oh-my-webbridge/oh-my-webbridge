import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

async function example(cli, args, filter) {
  const input = await cli(args);
  const output = execFileSync("jq", ["-cr", filter], { input, encoding: "utf8" });
  assert(output.trim());
  const prefix =
    "omw " + args.map((value) => (value.startsWith("{") ? "'" + value + "'" : value)).join(" ");
  const command =
    (prefix.length > 58 ? prefix.replace(" '{", " \\\n  '{") : prefix) +
    " |\n  jq -cr '" +
    filter +
    "'";
  return { command, output };
}

export async function commands({ first, cli, render }) {
  for (const key of ["history", "reading_list"]) await first.toggle(key);
  await first.worker.evaluate(async () => {
    const url = "https://northline.test/catalogue/summer";
    await chrome.history.addUrl({ url });
    await chrome.readingList.addEntry({ url, title: "Summer catalogue", hasBeenRead: false });
  });
  const search = await example(
    cli,
    ["call", "books", "search", '{"query":"summer","sources":["history","reading_list"]}'],
    ".result.items[] | .url, .matches[].source",
  );
  assert.match(search.output, /history/);
  assert.match(search.output, /reading_list/);
  await render("search", { entries: [search] });
  for (const [name, path, selector, filter] of [
    [
      "extract",
      "orders/spring",
      "table",
      ".result.items[] | select(.spans[0]) |\n    {row, label: .spans[0].cell.text}",
    ],
    ["diagnose", "checkout", "#place-order", ".result.layout.samples[] | {x, hit, within}"],
  ]) {
    const url = "http://northline.test/" + path;
    const task = name === "extract" ? "order-book" : "cart";
    const [page] = await Promise.all([
      first.page.context().waitForEvent("page"),
      first.call(task, "navigate", { url }),
    ]);
    await first.call(task, "wait", { selector });
    assert.equal(page.url(), url);
    await page.setViewportSize({ width: 760, height: 475 });
    const args = name === "extract" ? { type: "tables" } : { selector };
    const entry = await example(cli, ["call", task, name, JSON.stringify(args)], filter);
    const rows = entry.output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    if (name === "diagnose") {
      assert.equal(rows.length, 3);
      assert(rows.every((point) => point.hit === "div" && !point.within));
    } else
      assert.deepEqual(
        rows.map((row) => row.label),
        ["Fiction", "Nonfiction", "Children"],
      );
    assert.equal(await page.locator("omw-activity").count(), 0);
    const screenshot = await page
      .locator(name === "extract" ? "#purchase-order" : "main")
      .screenshot();
    await render(name, {
      screenshot,
      title: "northline.test",
      entries: [entry],
      inset: name === "extract",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert(
      await page.evaluate(
        () =>
          document.body.scrollWidth <= innerWidth && document.querySelectorAll("h1").length === 1,
      ),
    );
    await page.screenshot({ path: "dist/media/features/" + name + "-mobile.png", fullPage: true });
  }
}

export async function profiles({ first, second, cli, render }) {
  const list = await example(cli, ["profiles", "list"], ".[] | [.alias, .browser] | @tsv");
  const discovery = await example(
    cli,
    ["capabilities", "--profile", "studio", "list_tabs"],
    ".result | {action, state, scope}",
  );
  assert.deepEqual(JSON.parse(discovery.output), {
    action: "list_tabs",
    state: "available",
    scope: "session",
  });
  const entries = [list, discovery];
  for (const [profile, alias, session, path] of [
    [first, "studio", "order", "orders/spring"],
    [second, "home", "listen", "listen/field-notes"],
  ]) {
    await profile.call(session, "navigate", { url: "http://northline.test/" + path });
    await profile.call(session, "wait", { selector: "h1" });
    entries.push(
      await example(
        cli,
        ["call", "--profile", alias, session, "list_tabs"],
        ".result.tabs[].title",
      ),
    );
  }
  await render("profiles", { entries });
}
