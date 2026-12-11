import { sendRoot } from "./cdp.js";
import { selectedScope } from "./frames.js";
import { fail, networkCommand, type Args, type JsonObject } from "./protocol.js";

type Entry = {
  requestId: string;
  url?: string;
  method?: string;
  status?: number;
  mimeType?: string;
  error?: string;
  complete?: boolean;
};
// A recording belongs to the CDP session of the frame selected at start: the
// root session, which also reports same-process frames, or the flat child
// session of a cross-process frame. Its events, response bodies and
// Network.disable stay in that session when another frame is selected later.
// It stops being live when that session stops reporting Network events, and
// keeps the requests it captured until stop or the next start.
type Recording = { sessionId: string | undefined; requests: Map<string, Entry>; live: boolean };
type IdleTracker = {
  sessionId: string | undefined;
  inflight: Set<string>;
  lastActivity: number;
  refs: number;
};
const recordings = new Map<number, Recording>();
const idleTrackers = new Map<number, IdleTracker>();
// Whether a live recording keeps Network events on in sessionId.
function recordingIn(tabId: number, sessionId: string | undefined): boolean {
  const recording = recordings.get(tabId);
  return recording?.live === true && recording.sessionId === sessionId;
}
export function event(tabId: number, method: string, params: JsonObject, sessionId?: string): void {
  const tracker = idleTrackers.get(tabId);
  if (tracker && tracker.sessionId === sessionId && typeof params.requestId === "string") {
    const id = params.requestId;
    if (method === "Network.requestWillBeSent") {
      const kind = typeof params.type === "string" ? params.type : "";
      if (kind !== "WebSocket" && kind !== "EventSource") {
        tracker.inflight.add(id);
        tracker.lastActivity = Date.now();
      }
    } else if (method === "Network.responseReceived") {
      if (tracker.inflight.has(id)) tracker.lastActivity = Date.now();
    } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      if (tracker.inflight.delete(id)) tracker.lastActivity = Date.now();
    }
  }
  const recording = recordings.get(tabId);
  // The target of a cross-process frame went away with its session.
  if (
    method === "Target.detachedFromTarget" &&
    recording?.sessionId !== undefined &&
    recording.sessionId === params.sessionId
  )
    recording.live = false;
  if (!recording?.live || recording.sessionId !== sessionId || typeof params.requestId !== "string")
    return;
  const buffer = recording.requests;
  const id = params.requestId;
  const entry = buffer.get(id) ?? { requestId: id };
  if (method === "Network.requestWillBeSent") {
    const request = params.request as { url: string; method: string };
    entry.url = request.url.slice(0, 8192);
    entry.method = request.method;
    entry.complete = false;
  } else if (method === "Network.responseReceived") {
    const response = params.response as { status: number; mimeType: string };
    entry.status = response.status;
    entry.mimeType = response.mimeType;
  } else if (method === "Network.loadingFinished") entry.complete = true;
  else if (method === "Network.loadingFailed") {
    entry.error =
      typeof params.errorText === "string" ? params.errorText : "network request failed";
    entry.complete = true;
  } else return;
  buffer.set(id, entry);
  if (buffer.size > 500) {
    const oldest = buffer.keys().next().value;
    if (oldest) buffer.delete(oldest);
  }
}
export function forget(tabId: number): void {
  recordings.delete(tabId);
  idleTrackers.delete(tabId);
}
// Network.disable sent through the cdp action ends the recording in its session.
export function networkDisabled(tabId: number, sessionId?: string): void {
  const recording = recordings.get(tabId);
  if (recording && recording.sessionId === sessionId) recording.live = false;
}
export async function watchNetworkIdle(
  tabId: number,
): Promise<{ state: () => { inflight: number; lastActivity: number }; stop: () => Promise<void> }> {
  const sessionId = selectedScope(tabId)?.sessionId;
  let tracker = idleTrackers.get(tabId);
  if (!tracker || tracker.sessionId !== sessionId) {
    if (!recordingIn(tabId, sessionId)) {
      await sendRoot(
        tabId,
        "Network.enable",
        { maxTotalBufferSize: 0, maxResourceBufferSize: 0 },
        sessionId,
      );
    }
    tracker = { sessionId, inflight: new Set(), lastActivity: Date.now(), refs: 0 };
    idleTrackers.set(tabId, tracker);
  }
  tracker.refs++;
  let stopped = false;
  return {
    state: () => ({ inflight: tracker.inflight.size, lastActivity: tracker.lastActivity }),
    stop: async () => {
      if (stopped) return;
      stopped = true;
      tracker.refs--;
      if (tracker.refs <= 0 && idleTrackers.get(tabId) === tracker) {
        idleTrackers.delete(tabId);
        if (!recordingIn(tabId, sessionId)) {
          await sendRoot(tabId, "Network.disable", {}, sessionId).catch(() => {});
        }
      }
    },
  };
}
export async function network(tabId: number, args: Args): Promise<object> {
  const command = networkCommand(args);
  if (command.cmd === "start") {
    const sessionId = selectedScope(tabId)?.sessionId;
    await sendRoot(
      tabId,
      "Network.enable",
      { maxTotalBufferSize: 8 << 20, maxResourceBufferSize: 1 << 20 },
      sessionId,
    );
    recordings.set(tabId, { sessionId, requests: new Map(), live: true });
    return { recording: true, capacity: 500 };
  }
  if (command.cmd === "stop") {
    const recording = recordings.get(tabId);
    // Forgotten first: a recording whose frame went away still ends.
    recordings.delete(tabId);
    // The session of a recording that is no longer live has no Network events
    // to stop.
    if (recording?.live === false) return { recording: false };
    // Without a recording, Network.disable goes to the selected frame's session.
    const sessionId = recording ? recording.sessionId : selectedScope(tabId)?.sessionId;
    const idle = idleTrackers.get(tabId);
    if (!idle || idle.sessionId !== sessionId)
      await sendRoot(tabId, "Network.disable", {}, sessionId);
    return { recording: false };
  }
  const recording = recordings.get(tabId);
  if (command.cmd === "detail") {
    const { requestId } = command;
    if (!recording)
      fail("request_missing", "network is not recording; start it, then repeat the request");
    // A stopped recording's session no longer keeps response bodies, or is gone.
    if (!recording.live)
      fail("request_missing", "network recording stopped; start it, then repeat the request");
    const entry = recording.requests.get(requestId);
    if (!entry) fail("request_missing", "request was not captured or has been evicted");
    if (!entry.complete)
      fail("request_pending", "response body is not complete; wait for complete:true");
    if (entry.error) fail("request_failed", entry.error);
    const body = await sendRoot<{ body: string; base64Encoded: boolean }>(
      tabId,
      "Network.getResponseBody",
      { requestId },
      recording.sessionId,
    );
    if (body.body.length > 2 << 20)
      fail("result_too_large", "response body exceeds 2 Mi characters");
    return { ...entry, ...body };
  }
  // recording tells an idle recording from one that is not running.
  return {
    recording: recording?.live === true,
    requests: [...(recording?.requests.values() ?? [])].filter(
      (entry) => !args.filter || entry.url?.includes(args.filter),
    ),
  };
}
