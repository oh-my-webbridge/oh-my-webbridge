import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import {
  compareVersionsDesc,
  githubRetryDelay,
  mergeReleases,
  normalizeRelease,
  parseSemver,
  readExistingSums,
  syncPublishedReleases,
  writeReleasesSite,
} from "../scripts/pages-releases.mjs";

test("a tagged sync requires a fresh stable target before writing any files", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "omw-pages-target-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const tag = "v0.7.2";
  const stale = { tag_name: tag };
  const older = { tag_name: "v0.7.1" };
  const index = join(outDir, "index.json");
  for (const existing of [null, [stale]]) {
    if (existing) await writeFile(index, JSON.stringify(existing));
    for (const rawReleases of [
      [older],
      [{ ...stale, draft: true }],
      [{ ...stale, prerelease: true }],
    ]) {
      await assert.rejects(
        syncPublishedReleases({ outDir, tag, existing, rawReleases }),
        /no published stable release for v0\.7\.2/u,
      );
    }
    await assert.rejects(
      syncPublishedReleases({ outDir, tag, existing, rawReleases: [stale] }),
      /has no SHA256SUMS asset/u,
    );
    if (existing) assert.equal(await readFile(index, "utf8"), JSON.stringify(existing));
    else await assert.rejects(readFile(index), { code: "ENOENT" });
    await assert.rejects(readFile(join(outDir, "latest.json")), { code: "ENOENT" });
  }
});

test("GitHub retries stop on permanent errors and after the fifth attempt", () => {
  for (const message of [
    "gh: Not Found (HTTP 404)",
    "HTTP 408",
    "HTTP 429",
    "HTTP 502",
    "TLS handshake timeout",
    "connection reset by peer",
    "unexpected EOF",
  ]) {
    const error = { stderr: Buffer.from(message) };
    assert.deepEqual(
      [1, 2, 3, 4, 5].map((attempt) => githubRetryDelay(error, attempt)),
      [1000, 2000, 4000, 8000, 0],
    );
  }
  assert.equal(githubRetryDelay({ killed: true, signal: "SIGTERM" }, 1), 1000);
  for (const stderr of [
    "HTTP 401",
    "HTTP 403",
    "assets/404123",
    "HTTP 422",
    "gh: timeout (HTTP 403)",
    "",
  ]) {
    assert.equal(githubRetryDelay({ stderr }, 1), 0);
  }
});

test("a downloaded checksum file cannot override a different published digest", () => {
  const digest = createHash("sha256").update("published").digest("hex");
  const sumsSha256 = createHash("sha256").update("different").digest("hex");
  const raw = { tag_name: "v0.7.2", assets: [{ name: "SHA256SUMS", digest: `sha256:${digest}` }] };
  assert.throws(
    () => normalizeRelease(raw, { sumsSha256 }),
    /SHA256SUMS digest mismatch for v0\.7\.2/u,
  );
});

test("only publication uses the rebuilt package, including on a release rerun", async () => {
  const { jobs } = parse(await readFile(".github/workflows/release.yml", "utf8"));
  assert.ok(jobs.publish.needs.includes("package"));
  const downloads = (step) => step.uses?.startsWith("actions/download-artifact@");
  const download = jobs.publish.steps.find(downloads);
  assert.equal(download.with.name, "${{ needs.package.outputs.artifact }}");
  assert.equal(download.with.path, "dist/release/");
  assert.deepEqual(jobs.pages.needs, ["publish"]);
  assert.equal(jobs.pages.if, "startsWith(github.ref, 'refs/tags/v')");
  assert.equal(jobs.pages.steps.some(downloads), false);
  const sync = jobs.pages.steps.find((step) => step.with?.sync).with.sync;
  assert.ok(sync.includes('--tag "$GITHUB_REF_NAME"'));
  assert.doesNotMatch(sync, /--release-dir|dist\/release/u);
});

test("manual Pages deployments require the main branch even for a standalone sync", async () => {
  const { jobs } = parse(await readFile(".github/workflows/pages.yml", "utf8"));
  assert.match(jobs.deploy.if, /github\.ref == 'refs\/heads\/main' &&/u);
  assert.match(jobs.deploy.if, /needs\.plan\.result == 'success'/u);
  assert.match(
    jobs.deploy.if,
    /needs\.plan\.outputs\.docs == 'false' && needs\.build\.result == 'skipped'/u,
  );
});

test("Pages can deploy a standalone sync when the docs build is skipped", async () => {
  const { jobs } = parse(await readFile(".github/workflows/pages.yml", "utf8"));
  const condition = jobs.deploy.if;
  // Without a status function Actions implicitly requires success() from every dependency.
  assert.match(condition, /!cancelled\(\)/u);
  assert.match(condition, /needs\.build\.result == 'skipped'/u);
  assert.match(condition, /github\.event_name != 'pull_request'/u);
  for (const lane of ["installer", "media", "releases"]) {
    assert.ok(condition.includes(`needs.plan.outputs.${lane} == 'true'`));
  }
});

test("a rerun reuses only a checksum file matching the published digest", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "omw-pages-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const published = Buffer.from("published checksums\n");
  const digest = `sha256:${createHash("sha256").update(published).digest("hex")}`;
  const path = join(dir, "v0.7.1", "SHA256SUMS");
  assert.equal(await readExistingSums(dir, "0.7.1", digest), null);
  await mkdir(join(dir, "v0.7.1"));
  await writeFile(path, "rebuilt checksums\n");
  assert.equal(await readExistingSums(dir, "0.7.1", digest), null);
  await writeFile(path, published);
  assert.equal(await readExistingSums(dir, "0.7.1", undefined), null);
  assert.deepEqual(await readExistingSums(dir, "0.7.1", digest), published);
});

test("parseSemver and compareVersionsDesc order stable tags numerically", () => {
  assert.deepEqual(parseSemver("v0.10.2"), [0, 10, 2]);
  assert.equal(parseSemver("v0.10.2-rc.1"), null);
  assert.equal(parseSemver("0.10.2"), null);
  const sorted = ["v0.2.0", "v0.10.0", "v0.9.1"].sort(compareVersionsDesc);
  assert.deepEqual(sorted, ["v0.10.0", "v0.9.1", "v0.2.0"]);
});

test("normalizeRelease rewrites SHA256SUMS URL to GitHub Pages and skips prereleases", () => {
  assert.equal(normalizeRelease({ tag_name: "v1.0.0", draft: true, prerelease: false }), null);
  assert.equal(normalizeRelease({ tag_name: "v1.0.0-rc.1", draft: false, prerelease: true }), null);

  const sums = "abc  omw.tar.gz\n";
  const sumsSha = createHash("sha256").update(sums).digest("hex");
  const entry = normalizeRelease(
    {
      tag_name: "v0.7.0",
      draft: false,
      prerelease: false,
      html_url: "https://github.com/oh-my-webbridge/oh-my-webbridge/releases/tag/v0.7.0",
      published_at: "2026-12-19T00:00:00Z",
      body: '<!-- omw-release: {"breaking":false,"security":false} -->',
      assets: [
        {
          name: "SHA256SUMS",
          browser_download_url:
            "https://github.com/oh-my-webbridge/oh-my-webbridge/releases/download/v0.7.0/SHA256SUMS",
          digest: `sha256:${sumsSha}`,
        },
        {
          name: "omw-0.7.0-darwin-arm64.tar.gz",
          browser_download_url:
            "https://github.com/oh-my-webbridge/oh-my-webbridge/releases/download/v0.7.0/omw-0.7.0-darwin-arm64.tar.gz",
          digest: "sha256:1111",
        },
      ],
    },
    { pagesOrigin: "https://oh-my-webbridge.github.io/", sumsSha256: sumsSha },
  );

  assert.equal(entry.version, "0.7.0");
  assert.deepEqual(entry.assets[0], {
    name: "SHA256SUMS",
    browser_download_url: "https://oh-my-webbridge.github.io/releases/v0.7.0/SHA256SUMS",
    digest: `sha256:${sumsSha}`,
  });
  assert.deepEqual(entry.assets[1], {
    name: "omw-0.7.0-darwin-arm64.tar.gz",
    browser_download_url:
      "https://github.com/oh-my-webbridge/oh-my-webbridge/releases/download/v0.7.0/omw-0.7.0-darwin-arm64.tar.gz",
    digest: "sha256:1111",
  });
});

test("mergeReleases and writeReleasesSite write index.json, latest.json and versioned SHA256SUMS", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "omw-pages-releases-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const v6 = { tag_name: "v0.6.0", version: "0.6.0", draft: false, prerelease: false, assets: [] };
  const v7 = { tag_name: "v0.7.0", version: "0.7.0", draft: false, prerelease: false, assets: [] };
  const merged = mergeReleases([v6], [v7]);
  assert.deepEqual(
    merged.map((entry) => entry.tag_name),
    ["v0.7.0", "v0.6.0"],
  );

  await writeReleasesSite({
    outDir: dir,
    entries: merged,
    sumsByVersion: { "0.7.0": "deadbeef  omw-0.7.0.tar.gz\n" },
  });

  const index = JSON.parse(await readFile(join(dir, "index.json"), "utf8"));
  const latest = JSON.parse(await readFile(join(dir, "latest.json"), "utf8"));
  const sums = await readFile(join(dir, "v0.7.0/SHA256SUMS"), "utf8");
  assert.equal(index.length, 2);
  assert.equal(index[0].tag_name, "v0.7.0");
  assert.equal(latest.tag_name, "v0.7.0");
  assert.equal(sums, "deadbeef  omw-0.7.0.tar.gz\n");
});
