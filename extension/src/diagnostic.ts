import { fail, validateDiagnostic, type Args, type JsonObject, type Budget } from "./protocol.js";
import { assertOwner } from "./state.js";
export async function diagnostic(
  name: string,
  tabId: number,
  args: Args,
  budget: Budget,
  frame: () => string,
  read: (args: Args) => Promise<JsonObject>,
) {
  validateDiagnostic(args);
  const scope = frame();
  const before = await read({});
  budget.check();
  const result = await read(args);
  if (typeof result.error === "string") fail(result.error, "select one live element");
  const after = await read({});
  const tab = await chrome.tabs.get(tabId);
  assertOwner(name, tabId);
  if (
    !before.stamp ||
    result.stamp !== before.stamp ||
    after.stamp !== before.stamp ||
    frame() !== scope ||
    tab.discarded
  )
    fail("stale_document", "the target changed during measurement");
  const { stamp: _stamp, identity, ...observation } = result;
  const markerKey =
    typeof identity === "string"
      ? Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity))),
          (b) => b.toString(16).padStart(2, "0"),
        ).join("")
      : null;
  budget.check();
  return { ...observation, markerKey };
}
