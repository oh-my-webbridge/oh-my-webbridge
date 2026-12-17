import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const result = await build({
  entryPoints: ["extension/src/task-tabs.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { inspectTaskTabs } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
);

const task = { borrowed: [2] };
const page = { active: false, url: "https://example.org/notes?q=1" };
const filter = { lastAccessedBefore: 100.5, fields: ["active"] };

test("only eligible background tabs can contribute an unknown access time", () => {
  const unknown = [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY];
  const tabs = unknown.map((lastAccessed, i) => ({ ...page, id: i + 1, lastAccessed }));
  const result = inspectTaskTabs(
    filter,
    [
      ...tabs,
      { ...page, id: 6, incognito: true },
      { ...page, id: 7, active: true },
      { ...page, id: 8, url: "about:blank" },
    ],
    task,
  );
  assert.equal(result.unknownLastAccessed, unknown.length);
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.duplicates, []);
});

test("fractional times, repeated addresses and borrowed tabs retain their original order", () => {
  const tabs = [100.5, 100.4, 101, 89].map((lastAccessed, i) => ({
    ...page,
    id: i + 1,
    lastAccessed,
  }));
  const result = inspectTaskTabs(filter, tabs, task);
  assert.equal(result.unknownLastAccessed, 0);
  assert.deepEqual(result.duplicates, [[2, 4]]);
  assert.deepEqual(
    result.items.map((t) => [t.tabId, t.borrowed]),
    [
      [2, true],
      [4, false],
    ],
  );
  assert.equal(JSON.stringify(result).includes("?q="), false);
  assert.ok(result.items.every((t) => !Object.hasOwn(t, "lastAccessed")));
});

test("without a cutoff the reader sees the active tab and missing timestamps", () => {
  const result = inspectTaskTabs(
    {},
    [
      { ...page, id: 1, active: true },
      { ...page, id: 2 },
    ],
    task,
  );
  assert.equal(Object.hasOwn(result, "unknownLastAccessed"), false);
  assert.equal(result.items[0].active, true);
  assert.equal(result.items[1].lastAccessed, "unknown");
  assert.deepEqual(result.duplicates, [[1, 2]]);
});
