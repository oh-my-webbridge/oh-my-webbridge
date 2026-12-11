import { fail, fault, type CookiesCommand, type JsonObject } from "../protocol.js";

const sameSites = { Strict: "strict", Lax: "lax", None: "no_restriction" } as const;
function cookieUrl(cookie: chrome.cookies.Cookie): string {
  return `${cookie.secure ? "https" : "http"}://${cookie.domain.replace(/^\./u, "")}${cookie.path}`;
}
// Same fields as Chrome's Network.Cookie for the ones both browsers know.
function view(cookie: chrome.cookies.Cookie): JsonObject {
  const sameSite = Object.entries(sameSites).find(([, value]) => value === cookie.sameSite)?.[0];
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expirationDate ?? -1,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    session: cookie.session,
    ...(sameSite ? { sameSite } : {}),
    ...(cookie.partitionKey?.topLevelSite
      ? { partitionKey: { topLevelSite: cookie.partitionKey.topLevelSite } }
      : {}),
  };
}
// Firefox partitions third-party cookies by top-level site; an empty
// partitionKey selects every partition, matching what the page can see.
async function all(url: string, storeId: string): Promise<chrome.cookies.Cookie[]> {
  return chrome.cookies.getAll({ url, storeId, partitionKey: {} });
}
// storeId is the cookie store of the tab. Without it Firefox uses the
// background's store, the default one, also for a tab in a container.
export async function cookies(
  url: string,
  storeId: string,
  command: CookiesCommand,
): Promise<object> {
  if (command.cmd === "set") {
    const { name, value, domain, path, secure, httpOnly, expires, sameSite } = command.cookie;
    // Firefox rejects a cookie that the page URL cannot set, such as one for
    // another domain, and a cookie its own cookie checks refuse.
    try {
      await chrome.cookies.set({
        url,
        storeId,
        name,
        value,
        ...(domain === undefined ? {} : { domain }),
        ...(path === undefined ? {} : { path }),
        ...(secure === undefined ? {} : { secure }),
        ...(httpOnly === undefined ? {} : { httpOnly }),
        ...(expires === undefined ? {} : { expirationDate: expires }),
        ...(sameSite === undefined ? {} : { sameSite: sameSites[sameSite] }),
      });
    } catch (error) {
      fail("invalid_args", `cookies set: ${fault(error as Error).message}`);
    }
    return { success: true };
  }
  if (command.cmd === "delete" || command.cmd === "clear") {
    const name = command.cmd === "delete" ? command.name : undefined;
    for (const cookie of await all(url, storeId))
      if (name === undefined || cookie.name === name)
        await chrome.cookies.remove({
          url: cookieUrl(cookie),
          name: cookie.name,
          storeId: cookie.storeId,
          ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
        });
    return { success: true };
  }
  return { cookies: (await all(url, storeId)).map(view) };
}
