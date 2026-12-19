// Compose actual review surfaces at their native CSS width. Terminal examples
// use the command and stdout from the same invocation.
export async function terminal({ page, entries = [], output, windows, screenshot, title, inset }) {
  await page.setContent(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.5 system-ui, sans-serif; }
  .capture { width: 748px; padding: 32px; background: #f0f1f3; }
  .reviews { width: 684px; background: #f4f5f7; }
  .window { position: relative; }
  .window + .window { margin-top: 28px; }
  .caption { font-weight: 600; margin: 0 0 10px 4px; color: #41464f; }
  .panel { display: block; width: 100%; border-radius: 14px; }
  .reviews .panel { box-shadow: 0 7px 20px rgba(16,19,24,.06), 0 1px 2px rgba(16,19,24,.04); }
  .example { border-radius: 14px; overflow: hidden; box-shadow: 0 10px 24px rgba(16,19,24,.10); }
  .example .panel { border-radius: 0; background:white; }
  .example .inset { padding: 24px; }
  .example .caption { text-align: center; font-weight: 500; background: #fbfbfc;
    border-bottom: 1px solid #e6e7eb; margin: 0; padding: 10px; }
  .body { padding: 24px 28px; font: 15px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
    font-variant-ligatures: none; color: #f6f7f9; background: #171a1f; }
  .entry + .entry { padding-top: 16px; margin-top: 16px; border-top: 1px solid #33373e; }
  .command, .output { white-space: pre-wrap; overflow-wrap: anywhere; }
  .command { font-weight: 600; padding-inline-start: 2ch; text-indent: -2ch; }
  .prompt { color: #a0a8b2; }
  .output { margin-top: 8px; color: #c5cbd3; }
</style></head><body><main class="capture"></main></body></html>`);
  const data = (png) => png && "data:image/png;base64," + png.toString("base64");
  await page.evaluate(
    async ({ panels, items, reviews }) => {
      const frame = document.querySelector(".capture");
      frame.classList.toggle("reviews", reviews);
      const append = (parent, tag, style, text) => {
        const element = document.createElement(tag);
        element.className = style;
        if (text) element.textContent = text;
        parent.append(element);
        return element;
      };
      for (const { image, caption, padded } of panels) {
        const surface = append(frame, "section", reviews ? "window" : "window example");
        if (caption) append(surface, "div", "caption", caption);
        if (image) {
          const panel = append(surface, "img", padded ? "panel inset" : "panel");
          panel.src = image;
          await panel.decode();
        }
        if (!items.length) continue;
        const body = append(surface, "div", "body");
        for (const { command, output: result } of items) {
          const entry = append(body, "div", "entry");
          const line = append(entry, "div", "command");
          append(line, "span", "prompt", "$ ");
          line.append(document.createTextNode(command));
          if (result?.trim()) append(entry, "div", "output", result.trimEnd());
        }
      }
    },
    {
      panels: (windows ?? [{ screenshot, title, inset }]).map((item) => ({
        image: data(item.screenshot),
        caption: item.title,
        padded: item.inset,
      })),
      items: entries,
      reviews: Boolean(windows),
    },
  );
  const capture = page.locator(".capture");
  if (output) await capture.screenshot({ path: output });
  return capture;
}
