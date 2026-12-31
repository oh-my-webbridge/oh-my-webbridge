import { GlobeIcon } from "lucide-react";
import { useState } from "react";
import type * as React from "react";
import { isFirefox } from "@/lib/extension";
import { cn } from "@/lib/utils";

// Opening a review must not contact the sites whose addresses it lists.
function cachedIcon(url?: string, favIconUrl?: string): string | undefined {
  if (favIconUrl?.startsWith("data:image/")) return favIconUrl;
  if (isFirefox || !url || !/^https?:\/\//iu.test(url)) return undefined;
  return chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`);
}

function SiteGlyph({ url, favIconUrl }: { url?: string; favIconUrl?: string }): React.ReactElement {
  const src = cachedIcon(url, favIconUrl);
  const [failed, setFailed] = useState(false);

  if (failed || !src) {
    return <GlobeIcon className="size-3 text-muted-foreground" />;
  }
  return (
    <img
      alt=""
      className="size-3.5 object-contain"
      decoding="async"
      onError={() => setFailed(true)}
      referrerPolicy="no-referrer"
      src={src}
    />
  );
}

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
