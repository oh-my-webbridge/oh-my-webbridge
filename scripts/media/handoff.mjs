import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { terminal } from "./terminal.mjs";

// Keep the window fixed while the handoff form gives way to the receipt.
export async function handoff({ page, sheet, output, root }) {
  const panel = page.locator("#inbox-review");
  const details = page.locator("#inbox-include-url");
  await details.waitFor();
  await panel.scrollIntoViewIfNeeded();
  const region = await terminal({
    page: sheet,
    windows: [{ screenshot: await panel.screenshot() }],
  });
  await region.evaluate((node) => {
    const frame = node.querySelector(".window");
    frame.style.height = Math.ceil(frame.getBoundingClientRect().height + 8) + "px";
  });
  const start = performance.now();
  const frames = [];
  async function recordFor(ms) {
    const stop = performance.now() + ms;
    do {
      const time = (performance.now() - start) / 1000;
      const png = await panel.screenshot();
      await region.locator(".panel").evaluate(
        async (image, src) => {
          image.src = src;
          await image.decode();
        },
        "data:image/png;base64," + png.toString("base64"),
      );
      const file = "frame-" + frames.length + ".png";
      await region.screenshot({ path: join(root, file) });
      frames.push({ time, file });
      await pause(45);
    } while (performance.now() < stop);
  }
  await details.focus();
  await recordFor(750);
  await details.press("Space");
  await recordFor(1300);
  await details.press("Space");
  await recordFor(800);
  await details.press("Tab");
  await page.locator("#inbox-destination").selectOption("purchasing");
  await page.locator("#inbox-send:enabled").waitFor();
  await recordFor(950);
  await page.keyboard.press("Tab");
  await recordFor(720);
  await page.locator("#inbox-send").press("Enter");
  await page.locator("[data-revoke]").waitFor();
  await recordFor(1300);
  const elapsed = (performance.now() - start) / 1000;
  if (elapsed >= 15) throw Error("Handoff recording exceeded 15 seconds");
  const list = frames.map(
    ({ time, file }, i) =>
      "file " + file + "\nduration " + ((frames[i + 1]?.time ?? elapsed) - time),
  );
  await writeFile(join(root, "frames.txt"), [...list, "file " + frames.at(-1).file].join("\n"));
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
      "-i",
      "frames.txt",
      "-filter_threads",
      "1",
      "-vf",
      "pad=ceil(iw/2)*2:ceil(ih/2)*2",
      "-r",
      "24",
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
      join(output, "inbox.mp4"),
    ],
    { cwd: root },
  );
}
