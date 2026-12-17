import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const result = await build({
  entryPoints: ["extension/src/workspace.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { remainingWorkspacePages } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
);

const workspace = { id: "notes", revision: 2 };
const receipt = {
  planId: "second",
  state: "stopped",
  count: 2,
  ordinals: [1, 3],
  next: 0,
  created: [],
  opened: [],
};
const task = { tabs: [7], borrowed: [] };
const run = { workspaceId: workspace.id, revision: 2, kept: [7], previous: [], receipt };

test("disconnect before the first open preserves every selected position", () => {
  const next = remainingWorkspacePages(run, receipt.planId, task, workspace);
  assert.deepEqual(next.ordinals, [1, 3]);
  assert.deepEqual(next.kept, [7]);
  assert.equal(next.uncertain, undefined);
  const opening = { ...run, receipt: { ...receipt, state: "opening" } };
  assert.throws(() => remainingWorkspacePages(opening, receipt.planId, task, workspace), {
    code: "stale_preview",
  });
});

test("an interrupted open needs a recorded ID and stays out of the next selection", () => {
  const interrupted = { ...receipt, state: "outcome_unknown", uncertain: 0 };
  const review = (created, tabs) =>
    remainingWorkspacePages(
      { ...run, receipt: { ...interrupted, created } },
      receipt.planId,
      { ...task, tabs },
      workspace,
    );
  assert.throws(() => review([], [7]), { code: "outcome_unknown" });
  for (const tabs of [[7, 8], [7]]) {
    const next = review([8], tabs);
    assert.equal(next.uncertain, 1);
    assert.deepEqual(next.ordinals, [3]);
    assert.deepEqual(next.kept, tabs);
  }
});

test("only the latest plan, saved revision and matching task tabs can continue", () => {
  const stopped = { ...run, receipt: { ...receipt, next: 1, opened: [8], created: [8] } };
  const live = { ...task, tabs: [7, 8] };
  const review = (session, planId = receipt.planId, saved = workspace) =>
    remainingWorkspacePages(stopped, planId, session, saved);
  assert.deepEqual(review(live).ordinals, [3]);
  assert.throws(() => review(live, "first"), { code: "stale_preview" });
  assert.throws(() => review(live, receipt.planId, { ...workspace, revision: 3 }), {
    code: "stale_preview",
  });
  for (const changed of [task, { ...live, tabs: [8, 7] }, { ...live, borrowed: [9] }]) {
    assert.throws(() => review(changed), { code: "stale_session" });
  }
});

test("repeated disconnects retain at most 32 earlier receipts", () => {
  const previous = Array.from({ length: 32 }, (_, i) => ({ ...receipt, planId: String(i) }));
  const review = (count) =>
    remainingWorkspacePages(
      { ...run, previous: previous.slice(0, count) },
      receipt.planId,
      task,
      workspace,
    );
  assert.deepEqual(review(31).ordinals, [1, 3]);
  assert.throws(() => review(32), { code: "storage_full" });
});
