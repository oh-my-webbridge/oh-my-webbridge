import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const defaultRepo = process.env.GITHUB_REPOSITORY ?? "oh-my-webbridge/oh-my-webbridge";
const defaultOrigin = process.env.OMW_PAGES_ORIGIN ?? "https://oh-my-webbridge.github.io";

const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");

export function parseSemver(tag) {
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(tag);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersionsDesc(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pb[i] - pa[i];
  }
  return 0;
}

export function normalizeRelease(raw, { pagesOrigin = defaultOrigin, sumsSha256 } = {}) {
  if (!raw || typeof raw !== "object" || raw.draft || raw.prerelease) return null;
  if (!parseSemver(raw.tag_name)) return null;
  const version = raw.tag_name.slice(1);
  const origin = pagesOrigin.replace(/\/+$/u, "");
  const rawAssets = Array.isArray(raw.assets) ? raw.assets : [];
  if (!rawAssets.some((asset) => asset?.name === "SHA256SUMS"))
    throw Error(`release ${raw.tag_name} has no SHA256SUMS asset`);

  const assets = rawAssets.map((asset) => {
    if (asset.name === "SHA256SUMS") {
      if (sumsSha256 && asset.digest && asset.digest !== `sha256:${sumsSha256}`)
        throw Error(`SHA256SUMS digest mismatch for ${raw.tag_name}`);
      return {
        name: "SHA256SUMS",
        browser_download_url: `${origin}/releases/v${version}/SHA256SUMS`,
        ...(sumsSha256
          ? { digest: `sha256:${sumsSha256}` }
          : asset.digest
            ? { digest: asset.digest }
            : {}),
      };
    }
    return {
      name: asset.name,
      browser_download_url: asset.browser_download_url,
      ...(asset.digest ? { digest: asset.digest } : {}),
    };
  });

  return {
    tag_name: raw.tag_name,
    version,
    draft: false,
    prerelease: false,
    html_url: raw.html_url ?? `https://github.com/${defaultRepo}/releases/tag/${raw.tag_name}`,
    published_at: raw.published_at ?? "",
    body: raw.body ?? "",
    assets,
  };
}

export function mergeReleases(existing, incoming) {
  const byTag = new Map();
  for (const list of [existing, incoming]) {
    for (const entry of list) {
      if (entry && parseSemver(entry.tag_name)) byTag.set(entry.tag_name, entry);
    }
  }
  return [...byTag.values()].sort((a, b) => compareVersionsDesc(a.tag_name, b.tag_name));
}

export async function writeReleasesSite({ outDir, entries, sumsByVersion }) {
  if (!entries.length) throw Error("no published stable releases to write");
  const sorted = [...entries].sort((a, b) => compareVersionsDesc(a.tag_name, b.tag_name));
  await mkdir(outDir, { recursive: true });
  for (const [version, sums] of Object.entries(sumsByVersion)) {
    const versionDir = join(outDir, `v${version}`);
    await mkdir(versionDir, { recursive: true });
    await writeFile(join(versionDir, "SHA256SUMS"), sums);
  }
  await writeFile(join(outDir, "index.json"), JSON.stringify(sorted, null, 2) + "\n");
  await writeFile(join(outDir, "latest.json"), JSON.stringify(sorted[0], null, 2) + "\n");
}

async function readExistingIndex(outDir) {
  try {
    const parsed = JSON.parse(await readFile(join(outDir, "index.json"), "utf8"));
    return Array.isArray(parsed) ? parsed : null;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

export async function readExistingSums(outDir, version, expectedDigest) {
  if (!expectedDigest) return null;
  try {
    const bytes = await readFile(join(outDir, `v${version}`, "SHA256SUMS"));
    return `sha256:${sha256Hex(bytes)}` === expectedDigest ? bytes : null;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

export function githubRetryDelay(error, attempt) {
  if (attempt >= 5) return 0;
  const message = String(error.stderr ?? "");
  const status = /\bHTTP (\d{3})\b/u.exec(message);
  const transient = status
    ? /^(?:404|408|429|5\d\d)$/u.test(status[1])
    : (error.killed && error.signal === "SIGTERM") ||
      /timeout|timed out|deadline exceeded|connection reset by peer|\bEOF\b|temporary failure in name resolution/iu.test(
        message,
      );
  return transient ? 1000 * 2 ** (attempt - 1) : 0;
}

async function ghReleaseBytes(path, ...args) {
  for (let attempt = 1; ; attempt++) {
    try {
      const { stdout } = await exec("gh", ["api", path, ...args], {
        timeout: 20000,
        maxBuffer: 16 << 20,
        encoding: "buffer",
      });
      return stdout;
    } catch (error) {
      const wait = githubRetryDelay(error, attempt);
      if (!wait) throw error;
      await delay(wait);
    }
  }
}

async function fetchSums(repo, sumsAsset) {
  return ghReleaseBytes(
    `repos/${repo}/releases/assets/${sumsAsset.id}`,
    "-H",
    "Accept: application/octet-stream",
  );
}

async function syncFromGitHub({ outDir, repo, pagesOrigin, tag }) {
  const existing = tag ? await readExistingIndex(outDir) : null;
  const rawReleases = [];
  if (!existing) {
    const lines = (
      await exec("gh", ["api", `repos/${repo}/releases`, "--paginate", "--jq", ".[]"], {
        maxBuffer: 64 << 20,
      })
    ).stdout
      .split("\n")
      .filter(Boolean);
    for (const line of lines) rawReleases.push(JSON.parse(line));
  }
  if (tag && !rawReleases.some((raw) => raw.tag_name === tag)) {
    const bytes = await ghReleaseBytes(`repos/${repo}/releases/tags/${tag}`);
    rawReleases.push(JSON.parse(bytes.toString("utf8")));
  }
  await syncPublishedReleases({ outDir, repo, pagesOrigin, tag, existing, rawReleases });
}

export async function syncPublishedReleases({
  outDir,
  repo,
  pagesOrigin,
  tag,
  existing,
  rawReleases,
}) {
  const releases = rawReleases.filter(
    (raw) => raw && !raw.draft && !raw.prerelease && parseSemver(raw.tag_name),
  );
  if (tag && !releases.some((raw) => raw.tag_name === tag))
    throw Error(`no published stable release for ${tag}`);
  const incoming = [];
  const sumsByVersion = {};
  for (const raw of releases) {
    const version = raw.tag_name.slice(1);
    const sumsAsset = (raw.assets ?? []).find((asset) => asset?.name === "SHA256SUMS");
    if (!sumsAsset) throw Error(`release ${raw.tag_name} has no SHA256SUMS asset`);

    const sumsBytes =
      (await readExistingSums(outDir, version, sumsAsset.digest)) ??
      (await fetchSums(repo, sumsAsset));
    const sumsSha256 = sha256Hex(sumsBytes);
    const entry = normalizeRelease(raw, { pagesOrigin, sumsSha256 });
    if (!entry) continue;
    incoming.push(entry);
    sumsByVersion[version] = sumsBytes;
  }

  const entries = mergeReleases(existing ?? [], incoming);
  await writeReleasesSite({ outDir, entries, sumsByVersion });
  console.log(
    `Synced ${incoming.length} release(s) (${entries.length} total, latest ${entries[0].tag_name}) into ${outDir}`,
  );
}

function parseArgs(argv) {
  const opts = {
    all: false,
    tag: "",
    outDir: "",
    repo: defaultRepo,
    pagesOrigin: defaultOrigin,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--all") opts.all = true;
    else if (arg === "--tag") opts.tag = argv[++i] ?? "";
    else if (arg === "--out") opts.outDir = argv[++i] ?? "";
    else if (arg === "--repo") opts.repo = argv[++i] ?? "";
    else if (arg === "--origin") opts.pagesOrigin = argv[++i] ?? "";
    else throw Error(`unknown argument: ${arg}`);
  }
  if (!opts.outDir) throw Error("--out is required");
  if (!opts.all && !opts.tag) throw Error("pass --all or --tag vX.Y.Z");
  if (opts.tag && !parseSemver(opts.tag)) throw Error(`invalid stable tag: ${opts.tag}`);
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  await syncFromGitHub(opts);
}
