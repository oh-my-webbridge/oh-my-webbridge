type Listener = (
  details: chrome.webRequest.OnBeforeSendHeadersDetails,
) => chrome.webRequest.BlockingResponse | undefined;
const listeners = new Map<number, Listener>();

export function forgetHeaders(tabId: number): void {
  const listener = listeners.get(tabId);
  if (listener) chrome.webRequest.onBeforeSendHeaders.removeListener(listener);
  listeners.delete(tabId);
}
// Adds the headers, which headerEntries checked, to every request of the tab,
// replacing the previous set and same-named request headers, like
// Network.setExtraHTTPHeaders in Chrome.
export function setExtraHeaders(tabId: number, values: [string, string][]): void {
  forgetHeaders(tabId);
  if (!values.length) return;
  const names = new Set(values.map(([name]) => name.toLowerCase()));
  const listener: Listener = (details) => ({
    requestHeaders: [
      ...(details.requestHeaders ?? []).filter((h) => !names.has(h.name.toLowerCase())),
      ...values.map(([name, value]) => ({ name, value })),
    ],
  });
  listeners.set(tabId, listener);
  chrome.webRequest.onBeforeSendHeaders.addListener(listener, { urls: ["<all_urls>"], tabId }, [
    "blocking",
    "requestHeaders",
  ]);
}
