import { GlobeIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type * as React from "react";
import { isFirefox } from "@/lib/extension";
import { cn } from "@/lib/utils";

const isHttpUrl = (value: string | undefined): value is string =>
  typeof value === "string" && /^https?:\/\//iu.test(value);

const isPublicHost = (hostname: string): boolean =>
  Boolean(hostname) &&
  hostname !== "localhost" &&
  hostname !== "::1" &&
  !/^127\.|^0\.0\.0\.0$|^\[::1\]$/u.test(hostname);

const isDirectIconUrl = (value: string | undefined): value is string =>
  typeof value === "string" && /^(https?:\/\/|data:image\/)/iu.test(value);

let sentinelPromise: Promise<string> | undefined;

async function bytesKey(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) return "";
  const buf = new Uint8Array(await res.arrayBuffer());
  let out = "";
  for (const byte of buf) out += byte.toString(16).padStart(2, "0");
  return out;
}

function defaultChromeGlobe(): Promise<string> {
  if (!sentinelPromise) {
    sentinelPromise = bytesKey(
      chrome.runtime.getURL("/_favicon/?pageUrl=https%3A%2F%2Finvalid.invalid%2F&size=32"),
    ).catch(() => "");
  }
  return sentinelPromise;
}

function fallbackUrl(url?: string, favIconUrl?: string): string | undefined {
  if (isDirectIconUrl(favIconUrl)) return favIconUrl;
  if (!isHttpUrl(url)) return undefined;
  try {
    const parsed = new URL(url);
    if (isPublicHost(parsed.hostname)) {
      return `https://icons.duckduckgo.com/ip3/${encodeURIComponent(parsed.hostname)}.ico`;
    }
  } catch {
    // Ignore malformed URLs.
  }
  return undefined;
}

function SiteGlyph({ url, favIconUrl }: { url?: string; favIconUrl?: string }): React.ReactElement {
  const fallback = fallbackUrl(url, favIconUrl);
  const needsChromeProbe =
    !isDirectIconUrl(favIconUrl) &&
    !isFirefox &&
    isHttpUrl(url) &&
    typeof chrome !== "undefined" &&
    Boolean(chrome.runtime?.getURL);

  const [src, setSrc] = useState<string | undefined>(() =>
    needsChromeProbe ? undefined : fallback,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!needsChromeProbe || !url) return;
    let active = true;
    const nativeSrc = chrome.runtime.getURL(
      `/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`,
    );
    void Promise.all([bytesKey(nativeSrc).catch(() => ""), defaultChromeGlobe()]).then(
      ([entryKey, sentinel]) => {
        if (!active) return;
        if (entryKey && entryKey !== sentinel) {
          setSrc(nativeSrc);
        } else {
          setSrc(fallback);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [needsChromeProbe, url, fallback]);

  if (failed || !src) {
    return <GlobeIcon className="size-3 text-muted-foreground" />;
  }
  return (
    <img
      alt=""
      className="size-3.5 object-contain"
      decoding="async"
      onError={() => {
        if (fallback && src !== fallback) {
          setSrc(fallback);
        } else {
          setFailed(true);
        }
      }}
      referrerPolicy="no-referrer"
      src={src}
    />
  );
}

// Website favicon resolver: browser native API (tab.favIconUrl / MV3 _favicon) -> DuckDuckGo -> Globe fallback.
export function SiteIcon({
  url,
  favIconUrl,
  className,
}: {
  url?: string;
  favIconUrl?: string;
  className?: string;
}): React.ReactElement {
  const key = `${url ?? ""}|${favIconUrl ?? ""}`;

  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-4.5 shrink-0 items-center justify-center overflow-hidden border border-border bg-(--omw-rail)",
        className,
      )}
    >
      <SiteGlyph favIconUrl={favIconUrl} key={key} url={url} />
    </span>
  );
}
