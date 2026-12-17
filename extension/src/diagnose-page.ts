import type { Args, JsonObject } from "./protocol.js";

export function diagnose(
  args: Pick<Args, "selector" | "checks" | "properties" | "marker">,
): JsonObject {
  const stamp = JSON.stringify([location.href, performance.timeOrigin]);
  if (!args.selector) return { stamp };
  let nodes: NodeListOf<Element>;
  let marker: NodeListOf<Element> | undefined;
  try {
    nodes = document.querySelectorAll(args.selector);
    if (args.marker) marker = document.querySelectorAll(args.marker);
  } catch {
    return { error: "invalid_selector" };
  }
  if (nodes.length !== 1) return { error: nodes.length ? "ambiguous_selector" : "element_missing" };
  const element = nodes[0]!;
  const selected = args.checks ?? ["layout", "styles", "accessibility"];
  const style = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  const result: JsonObject = {
    stamp,
    observedAt: Date.now(),
    viewport: { width: innerWidth, height: innerHeight, scale: devicePixelRatio },
    frame: window === window.top ? "main" : "frame_boundary",
    locale: document.documentElement.lang || navigator.language,
    origin: location.origin,
    tag: element.localName,
    ready: marker ? marker.length === 1 && !!marker[0]!.getClientRects().length : null,
  };
  if (marker) {
    const node = marker[0];
    const value = node instanceof HTMLElement ? node.innerText.trim() : "";
    result.ready =
      !!result.ready &&
      !!value &&
      value.length <= 1024 &&
      node?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) === true;
    if (result.ready)
      result.identity = JSON.stringify([location.href, args.selector, args.marker, value]);
  }
  if (selected.includes("layout")) {
    const area = rect.width * rect.height;
    let left = Math.max(0, rect.left),
      right = Math.min(innerWidth, rect.right);
    let top = Math.max(0, rect.top),
      bottom = Math.min(innerHeight, rect.bottom);
    const fraction = () =>
      area > 0 ? Math.min(1, (Math.max(right - left, 0) * Math.max(bottom - top, 0)) / area) : 0;
    const viewportFraction = fraction();
    const clippedBy: string[] = [];
    let hidden = style.visibility !== "visible";
    let transformed = false;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const css = getComputedStyle(node);
      if (css.opacity === "0" || css.display === "none" || css.contentVisibility === "hidden")
        hidden = true;
      if (css.transform !== "none") transformed = true;
      if (node === element || (css.overflowX === "visible" && css.overflowY === "visible"))
        continue;
      const box = node.getBoundingClientRect();
      const previous = fraction();
      if (css.overflowX !== "visible") {
        left = Math.max(left, box.left + node.clientLeft);
        right = Math.min(right, box.left + node.clientLeft + node.clientWidth);
      }
      if (css.overflowY !== "visible") {
        top = Math.max(top, box.top + node.clientTop);
        bottom = Math.min(bottom, box.top + node.clientTop + node.clientHeight);
      }
      if (fraction() < previous && clippedBy.length < 16) clippedBy.push(node.localName);
    }
    const visibleFraction = hidden ? 0 : fraction();
    const samples: JsonObject[] = [];
    if (visibleFraction > 0) {
      for (const ratio of [0.25, 0.5, 0.75]) {
        const x = left + (right - left) * ratio,
          y = (top + bottom) / 2;
        const hit = document.elementFromPoint(x, y);
        samples.push({ x, y, hit: hit?.localName ?? null, within: !!hit && element.contains(hit) });
      }
    }
    result.layout = {
      state: "observed",
      coordinates: "frame_viewport",
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      viewportFraction,
      visibleFraction,
      clippedBy,
      hidden,
      transformed,
      samples,
    };
  }
  if (selected.includes("styles")) {
    const properties = args.properties ?? ["display", "visibility", "overflow"];
    result.styles = {
      state: "observed",
      ...Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name)])),
    };
  }
  if (selected.includes("accessibility")) {
    const labels = "labels" in element ? (element as HTMLInputElement).labels : null;
    const labelled = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/u)
      .slice(0, 32)
      .some((id) => id && document.getElementById(id)?.textContent?.trim());
    const explicit = element.getAttribute("aria-label")?.trim();
    const native = labels && Array.from(labels).some((label) => label.textContent?.trim());
    const text =
      ["button", "a", "summary"].includes(element.localName) && element.textContent?.trim();
    const alt = element.getAttribute("alt");
    result.accessibility = {
      state: "observed",
      source: "dom",
      role: element.getAttribute("role")?.slice(0, 64) ?? null,
      hasName: !!(labelled || explicit || native || text || alt?.trim()),
      hasLabel: !!native,
      hasAlt: element.localName === "img" ? alt !== null : null,
    };
  }
  if (selected.includes("fonts"))
    result.fonts = { state: "observed", status: document.fonts.status, rendered: "unavailable" };
  if (selected.includes("performance")) {
    const navigation = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    result.performance = {
      state: "observed",
      duration: navigation?.duration ?? null,
      resources: performance.getEntriesByType("resource").length,
      since: performance.timeOrigin,
    };
  }
  if (!element.isConnected || stamp !== JSON.stringify([location.href, performance.timeOrigin]))
    return { error: "stale_document" };
  return result;
}
