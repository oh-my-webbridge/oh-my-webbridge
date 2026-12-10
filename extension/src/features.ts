import {
  cause,
  clearRefs,
  countNodes,
  evaluate,
  nodeCommand,
  onNode,
  send,
  sendRoot,
} from "./cdp.js";
import {
  childSession,
  clearLost,
  frameContext,
  frameTargets,
  resetScope,
  selectScope,
} from "./frames.js";
import {
  consoleCommand,
  cookiesArgs,
  emulation,
  fail,
  frameCommand,
  getArgs,
  mouseArgs,
  pause,
  storageArgs,
  stringArg,
  type Args,
  type Budget,
  type JsonObject,
} from "./protocol.js";

// A console recording keeps its entries after it stops being live, until stop
// or the next start.
type ConsoleLog = { entries: { level: string; text: string; timestamp: number }[]; live: boolean };
const logs = new Map<number, ConsoleLog>();
const dialogs = new Map<number, JsonObject>();
export function observe(tabId: number, method: string, params: JsonObject): void {
  if (method === "Page.javascriptDialogOpening") dialogs.set(tabId, params);
  if (method === "Page.javascriptDialogClosed") dialogs.delete(tabId);
  const log = logs.get(tabId);
  if (!log?.live) return;
  const buffer = log.entries;
  if (method === "Runtime.consoleAPICalled") {
    const args = params.args as { value?: string | number | boolean; description?: string }[];
    buffer.push({
      level: typeof params.type === "string" ? params.type : "log",
      text: args
        .map((v) => JSON.stringify(v.value ?? v.description ?? ""))
        .join(" ")
        .slice(0, 8192),
      timestamp: Date.now(),
    });
  } else if (method === "Runtime.exceptionThrown")
    buffer.push({
      level: "error",
      text: JSON.stringify(params.exceptionDetails).slice(0, 8192),
      timestamp: Date.now(),
    });
  if (buffer.length > 200) buffer.splice(0, buffer.length - 200);
}
export function forgetObservations(tabId: number): void {
  logs.delete(tabId);
  dialogs.delete(tabId);
}
// Runtime.disable sent through the cdp action to the tab's root session stops
// the console events of the main frame, and so the recording; its entries stay
// until stop, clear or start.
export function consoleDisabled(tabId: number): void {
  const log = logs.get(tabId);
  if (log) log.live = false;
}
async function tick(budget: Budget): Promise<void> {
  budget.check();
  await pause(50, budget.signal);
}
export async function feature(
  action: string,
  tabId: number,
  args: Args,
  budget: Budget,
): Promise<object | undefined> {
  const selector = args.selector;
  switch (action) {
    case "get": {
      const { property, attribute } = getArgs(args);
      if (property === "title" || property === "url")
        return {
          value: await evaluate(tabId, property === "title" ? "document.title" : "location.href"),
        };
      if (property === "count")
        return {
          value: await countNodes(tabId, stringArg(selector, "selector")),
        };
      const value = await onNode(
        tabId,
        stringArg(selector, "selector"),
        `function(property,attribute){switch(property){case'text':return this.innerText??this.textContent;case'html':return this.innerHTML;case'value':return this.value??null;case'attr':return this.getAttribute(attribute);case'box':{const r=this.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}}case'styles':return Object.fromEntries(Array.from(getComputedStyle(this)).map(k=>[k,getComputedStyle(this).getPropertyValue(k)]))}}`,
        [property, attribute],
      );
      return { value };
    }
    case "is": {
      const property = args.property ?? "visible";
      if (!["visible", "enabled", "checked", "editable"].includes(property))
        fail("invalid_args", "unsupported state property");
      return {
        value: await onNode(
          tabId,
          stringArg(selector, "selector"),
          `function(p){if(p==='visible')return !!this.getClientRects().length&&getComputedStyle(this).visibility!=='hidden';if(p==='enabled')return !this.matches(':disabled,[aria-disabled=true]');if(p==='checked')return !!this.checked||this.getAttribute('aria-checked')==='true';return this.isContentEditable||(!this.readOnly&&!this.disabled&&('value'in this));}`,
          [property],
        ),
      };
    }
    case "focus":
      await nodeCommand(tabId, stringArg(selector, "selector"), "DOM.focus");
      return { success: true };
    case "check":
    case "uncheck": {
      const expected = action === "check";
      const target = stringArg(selector, "selector");
      const state = await onNode<{
        native: boolean;
        radio: boolean;
        valid: boolean;
        checked: boolean;
      }>(
        tabId,
        target,
        `function(){if(this instanceof HTMLInputElement&&(this.type==='checkbox'||this.type==='radio'))return {native:true,radio:this.type==='radio',valid:true,checked:!!this.checked};const role=(this.getAttribute('role')??'').trim().toLowerCase().split(/\\s+/)[0]??'';if(['checkbox','switch','menuitemcheckbox','radio','menuitemradio'].includes(role))return {native:false,radio:role==='radio'||role==='menuitemradio',valid:true,checked:this.getAttribute('aria-checked')==='true'};return {native:false,radio:false,valid:false,checked:false};}`,
      );
      if (!state.valid || (!expected && state.radio))
        fail("invalid_args", "expected checkbox or switch (radio supports check only)");
      if (state.checked !== expected) {
        if (state.native) {
          await nodeCommand(tabId, target, "DOM.focus");
          await send(tabId, "Input.dispatchKeyEvent", {
            type: "keyDown",
            key: " ",
            code: "Space",
            windowsVirtualKeyCode: 32,
            text: " ",
          });
          await send(tabId, "Input.dispatchKeyEvent", {
            type: "keyUp",
            key: " ",
            code: "Space",
            windowsVirtualKeyCode: 32,
          });
        } else {
          await onNode(
            tabId,
            target,
            "function(){if(this instanceof HTMLElement)this.click();else this.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true}));}",
          );
        }
      }
      const after = await onNode<boolean>(
        tabId,
        target,
        state.native
          ? "function(){return !!this.checked}"
          : "function(){return this.getAttribute('aria-checked')==='true'}",
      );
      if (after !== expected)
        fail("state_mismatch", "control did not reach requested checked state");
      return { success: true, checked: expected };
    }
    case "history": {
      resetScope(tabId);
      clearRefs(tabId);
      if (args.cmd === "reload") {
        await sendRoot(tabId, "Page.reload", { ignoreCache: false });
        return { success: true };
      }
      const history = await sendRoot<{
        currentIndex: number;
        entries: { id: number; url: string; title: string }[];
      }>(tabId, "Page.getNavigationHistory");
      const entry =
        history.entries[
          history.currentIndex + (args.cmd === "back" ? -1 : args.cmd === "forward" ? 1 : 0)
        ];
      if (args.cmd === "list" || !args.cmd) return history;
      if (!["back", "forward"].includes(args.cmd))
        fail("invalid_args", "history cmd must be list/back/forward/reload");
      if (!entry) fail("history_missing", "no navigation entry in that direction");
      await sendRoot(tabId, "Page.navigateToHistoryEntry", { entryId: entry.id });
      return { success: true, url: entry.url };
    }
    case "keyboard": {
      if (args.cmd === "insertText") {
        if (typeof args.text !== "string") fail("invalid_args", "text must be a string");
        await send(tabId, "Input.insertText", { text: args.text });
        return { success: true };
      }
      if (!["down", "up"].includes(args.cmd ?? ""))
        fail("invalid_args", "keyboard cmd must be down/up/insertText");
      const key = stringArg(args.key ?? args.keys, "key");
      const codes: Record<string, number> = {
        Enter: 13,
        Tab: 9,
        Escape: 27,
        Backspace: 8,
        Delete: 46,
        ArrowLeft: 37,
        ArrowRight: 39,
        ArrowUp: 38,
        ArrowDown: 40,
        Shift: 16,
        Control: 17,
        Alt: 18,
        Meta: 91,
      };
      await send(tabId, "Input.dispatchKeyEvent", {
        type: args.cmd === "down" ? "keyDown" : "keyUp",
        key,
        windowsVirtualKeyCode: codes[key] ?? key.toUpperCase().charCodeAt(0),
      });
      return { success: true };
    }
    case "mouse": {
      const { cmd, x, y, button, amount } = mouseArgs(args);
      const types = {
        move: "mouseMoved",
        down: "mousePressed",
        up: "mouseReleased",
        wheel: "mouseWheel",
      };
      await sendRoot(tabId, "Input.dispatchMouseEvent", {
        type: types[cmd],
        x,
        y,
        button: cmd === "move" ? "none" : button,
        clickCount: cmd === "down" || cmd === "up" ? 1 : 0,
        ...(cmd === "wheel" ? { deltaY: amount, deltaX: 0 } : {}),
      });
      return { success: true };
    }
    case "emulate": {
      const { metrics, colorScheme, geolocation, offline, headers } = emulation(args);
      if (metrics) await sendRoot(tabId, "Emulation.setDeviceMetricsOverride", metrics);
      if (colorScheme)
        await sendRoot(tabId, "Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value: colorScheme }],
        });
      if (geolocation)
        await sendRoot(tabId, "Emulation.setGeolocationOverride", { ...geolocation, accuracy: 1 });
      if (offline !== undefined) {
        const conditions = {
          offline,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        };
        await sendRoot(tabId, "Network.emulateNetworkConditionsByRule", {
          matchedNetworkConditions: [{ urlPattern: "", ...conditions }],
        });
        await sendRoot(tabId, "Network.overrideNetworkState", conditions);
      }
      if (headers)
        await sendRoot(tabId, "Network.setExtraHTTPHeaders", {
          headers: Object.fromEntries(headers),
        });
      return { success: true };
    }
    case "cookies": {
      const command = cookiesArgs(args);
      const url = await evaluate<string>(tabId, "location.href");
      // data can carry other Network.setCookie fields, such as priority.
      if (command.cmd === "set")
        return send(tabId, "Network.setCookie", {
          ...args.data,
          name: command.cookie.name,
          value: command.cookie.value,
          url,
        });
      if (command.cmd === "delete") {
        await send(tabId, "Network.deleteCookies", { name: command.name, url });
        return { success: true };
      }
      const result = await send<{
        cookies: { name: string; value: string; domain: string; path: string }[];
      }>(tabId, "Network.getCookies", { urls: [url] });
      if (command.cmd === "clear") {
        for (const cookie of result.cookies)
          await send(tabId, "Network.deleteCookies", {
            name: cookie.name,
            domain: cookie.domain,
            path: cookie.path,
          });
        return { success: true };
      }
      return result;
    }
    case "storage": {
      const { cmd, kind, name, value } = storageArgs(args);
      const result = await evaluate(
        tabId,
        `(() => {
        const storage = ${kind === "session" ? "sessionStorage" : "localStorage"};
        const cmd = ${JSON.stringify(cmd)};
        const name = ${JSON.stringify(name)};
        if (cmd === "set") storage.setItem(name, ${JSON.stringify(value)});
        else if (cmd === "remove") storage.removeItem(name);
        else if (cmd === "clear") storage.clear();
        return {origin: location.origin, kind: ${JSON.stringify(kind)}, value: cmd === 'get' ? storage.getItem(name) : Object.fromEntries(Array.from({length:storage.length},(_,i)=>{const key=storage.key(i);return [key,storage.getItem(key)]}))};
      })()`,
      );
      return result as object;
    }
    case "console": {
      const cmd = consoleCommand(args);
      if (cmd === "start") {
        // The first Runtime.enable of a debugger session reports what the
        // current document already logged and threw, before it answers.
        logs.set(tabId, { entries: [], live: true });
        try {
          await sendRoot(tabId, "Runtime.enable");
        } catch (error) {
          logs.delete(tabId);
          throw error;
        }
        return { recording: true };
      }
      if (cmd === "stop") {
        logs.delete(tabId);
        return { recording: false };
      }
      // clear starts no recording, and list answers recording: false rather
      // than an empty buffer that looks quiet.
      const log = logs.get(tabId);
      if (cmd === "clear") log?.entries.splice(0);
      return { recording: log?.live === true, entries: log?.entries ?? [] };
    }
    case "dialog_status":
      return { dialog: dialogs.get(tabId) ?? null };
    case "frame": {
      const cmd = frameCommand(args);
      if (cmd === "main") {
        resetScope(tabId);
        return { frame: "main" };
      }
      type Frame = { frame: { id: string; name?: string; url: string }; childFrames?: Frame[] };
      const root = await sendRoot<{ frameTree: Frame }>(tabId, "Page.getFrameTree");
      const frames: Frame[] = [];
      const visit = (f: Frame): void => {
        frames.push(f);
        for (const child of f.childFrames ?? []) visit(child);
      };
      visit(root.frameTree);
      // A frame's target can detach before Chrome reports it; its frames are gone.
      for (const sessionId of frameTargets(tabId)) {
        const child = await sendRoot<{ frameTree: Frame }>(
          tabId,
          "Page.getFrameTree",
          {},
          sessionId,
        ).catch((error: Error) => {
          if (cause(error) === "session") return undefined;
          throw error;
        });
        if (child) visit(child.frameTree);
      }
      const unique = new Map(frames.map((f) => [f.frame.id, f]));
      frames.splice(0, frames.length, ...unique.values());
      if (cmd === "list") return { frames: frames.map((f) => f.frame) };
      // A selector is resolved in the selected frame, or in the main frame once
      // the selected one is lost.
      clearLost(tabId);
      let frameId = args.frameId;
      if (args.selector) {
        const found = await nodeCommand<{ node: { frameId?: string } }>(
          tabId,
          args.selector,
          "DOM.describeNode",
          { depth: 1, pierce: true },
        );
        frameId = found.node.frameId;
      }
      frameId ??= frames.find(
        (f) => (args.name && f.frame.name === args.name) || (args.url && f.frame.url === args.url),
      )?.frame.id;
      if (!frameId) fail("frame_missing", "select frame by selector/frameId/name/url");
      const sessionId = childSession(tabId, frameId);
      await sendRoot(tabId, "Runtime.enable", {}, sessionId);
      let context = frameContext(tabId, frameId);
      while (!context && Date.now() + 100 < budget.deadline) {
        await tick(budget);
        context = frameContext(tabId, frameId);
      }
      if (!context)
        fail("frame_unavailable", "frame has no default execution context; retry after it loads");
      selectScope(tabId, context);
      return { ...context };
    }
    case "download": {
      const url = new URL(
        stringArg(args.url, "url"),
        await evaluate<string>(tabId, "location.href"),
      );
      if (!["http:", "https:"].includes(url.protocol))
        fail("invalid_args", "download URL must use HTTP(S)");
      const id = await chrome.downloads.download({
        url: url.href,
        saveAs: false,
        ...(args.filename ? { filename: args.filename } : {}),
      });
      try {
        for (;;) {
          budget.check();
          const item = (await chrome.downloads.search({ id }))[0];
          if (!item) fail("download_missing", "download disappeared");
          if (item.state === "complete")
            return { path: item.filename, sizeBytes: item.fileSize, mimeType: item.mime, id };
          if (item.state === "interrupted") fail("download_failed", item.error ?? "interrupted");
          await tick(budget);
        }
      } catch (error) {
        await chrome.downloads.cancel(id);
        throw error;
      }
    }
  }
  return undefined;
}
