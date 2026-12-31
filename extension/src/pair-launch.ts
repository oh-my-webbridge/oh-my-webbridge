const daemonOrigin = "http://127.0.0.1:17373";
const validSid = /^[0-9a-f]{32,64}$/u;

export function parsePairLaunchUrl(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== daemonOrigin || parsed.pathname !== "/pair/launch") {
      return undefined;
    }
    const sid = parsed.searchParams.get("sid") ?? "";
    return validSid.test(sid) ? sid : undefined;
  } catch {
    return undefined;
  }
}

export function redirectPairLaunchTab(tabId: number, rawUrl: string): boolean {
  const sid = parsePairLaunchUrl(rawUrl);
  if (!sid) return false;
  const setupUrl = chrome.runtime.getURL(`app.html#setup?sid=${sid}`);
  void chrome.tabs.update(tabId, { url: setupUrl }).catch(() => {});
  return true;
}
