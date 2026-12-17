export type Sample = { text: string; url: string; error?: string };

export function samplePage(selector: string, ready: string): Sample {
  const url = location.href;
  const problem = { text: "", url, error: "needs_review" };
  if (window.top !== window) return problem;
  let target: NodeListOf<Element>, marker: NodeListOf<Element>;
  try {
    target = document.querySelectorAll(selector);
    marker = document.querySelectorAll(ready);
  } catch {
    return { ...problem, error: "invalid_selector" };
  }
  const element = target[0];
  const visible = (e: Element) =>
    e instanceof HTMLElement &&
    e.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
      contentVisibilityAuto: true,
    }) &&
    getComputedStyle(e).contentVisibility !== "hidden";
  if (
    target.length !== 1 ||
    marker.length !== 1 ||
    !visible(marker[0]!) ||
    !(element instanceof HTMLElement) ||
    !visible(element) ||
    element.isContentEditable ||
    element.closest("input,textarea,select") ||
    element.querySelector('input:not([type="hidden" i]),textarea,select')
  )
    return problem;
  for (const child of element.querySelectorAll("[contenteditable]")) {
    if (child instanceof HTMLElement && child.isContentEditable) return problem;
  }
  const text = element.innerText.replace(/\r\n?/gu, "\n").trim();
  if (new TextEncoder().encode(text).length > 32768) return { ...problem, error: "too_large" };
  if (!text || !element.isConnected || location.href !== url) return problem;
  return { url, text };
}
