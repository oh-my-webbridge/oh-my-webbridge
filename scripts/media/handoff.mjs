import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { screencast } from "./stage.mjs";

// Film the live control throughout the interaction. Mask unrelated settings
// before Chrome captures the first frame.
export async function filmReview({ page, root, output }, name, selector, act) {
  const panel = page.locator(selector);
  await panel.waitFor();
  await page.bringToFront();
  const mask = await page.addStyleTag({
    content: `
    html { background: var(--omw-canvas); overflow-anchor: none; }
    body { visibility:hidden; }
    ${selector} { visibility:visible; }
  `,
  });
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await panel.evaluate((node) => window.scrollBy(0, node.getBoundingClientRect().top - 32));
  const box = await panel.boundingBox();
  if (Math.abs(box.y - 32) > 1 || box.height + 48 > viewport.height)
    throw Error(name + " does not fit in the recording");
  const work = join(root, name + "-frames");
  const capture = await screencast(page, work);
  let recording;
  try {
    await pause(850);
    await act();
    await pause(1500);
  } finally {
    recording = await capture.stop();
    await mask.evaluate((node) => node.remove());
  }
  const { frames, duration } = recording;
  if (duration >= 15 || frames.length < 10) throw Error(name + " incomplete recording");
  const list = frames.flatMap(({ time, file }, i) => [
    "file " + basename(file),
    "option framerate 60",
    "duration " + Math.max(0.001, (frames[i + 1]?.time ?? duration) - time),
  ]);
  list.push("file " + basename(frames.at(-1).file), "option framerate 60");
  await writeFile(join(work, "frames.txt"), list.join("\n") + "\n");
  const last = await panel.boundingBox();
  if (Math.abs(last.y - box.y) > 1 || last.height + 48 > viewport.height)
    throw Error(name + " result moved outside its frame");
  const tallest = Math.max(box.height, last.height);
  const height = Math.min(viewport.height, 5 * Math.ceil(Math.max(430, tallest + 64) / 5));
  const width = Math.ceil((height * 1.6) / 2) * 2;
  const filter = [
    "fps=60",
    `crop=iw*${box.width + 40}/${viewport.width}:ih*${height}/${viewport.height}:iw*${box.x - 20}/${viewport.width}:0`,
    "setsar=1",
    `pad=${2 * width}:ih:(ow-iw)/2:0:color=0xf4f5f7`,
  ].join(",");
  await promisify(execFile)(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-threads",
      "1",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      "frames.txt",
      "-filter_threads",
      "1",
      "-vf",
      filter,
      "-t",
      String(duration),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-threads",
      "2",
      "-crf",
      "17",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-an",
      join(output, name + ".mp4"),
    ],
    { cwd: work },
  );
  console.log(name, frames.length, "source frames", duration.toFixed(2), "s");
}

export async function handoff(context) {
  const { page } = context;
  const toggle = page.locator('#inbox-review [role="switch"][aria-labelledby="url-detail-label"]');
  await filmReview(context, "inbox", "#inbox-review", async () => {
    await toggle.click();
    await page.getByText("?sort=title#fiction", { exact: true }).waitFor();
    await pause(1350);
    await toggle.click();
    await pause(850);
    await page.locator("#inbox-destination").selectOption("purchasing");
    await page.locator("#inbox-send:enabled").waitFor();
    await pause(1000);
    await page.locator("#inbox-send").click({ delay: 120 });
    await page.locator("[data-revoke]").waitFor();
  });
}
