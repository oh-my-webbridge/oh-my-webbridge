# Inspect browser activity and manage idle task tabs

Design proposal · tab controls, downloads and profile inventory

When a browser feels slow, users first need to know which task tabs are playing audio, which are already asleep and which still have work in progress. Provide observations with their source and age. A tab count or a page heap sample cannot establish how much memory closing a tab would free.

## Start with owned tabs

```json
{
  "session": "reading",
  "action": "tabs",
  "args": { "cmd": "inspect", "fields": ["audible", "discarded", "lastAccessed", "pinned"] }
}
```

Read the session's live tab set using the [existing ownership rules](../docs/content/docs/sessions.mdx). Identify borrowed rows and restrict controls to owned tabs. Include an observation time. A missing field has state `unknown` or `unsupported`. In particular, an unknown audio state cannot count as silent.

- Group duplicates by exact address within the session. Preserve distinct fragments and query strings. Display the title and origin by default. Leave every copy open.
- Let callers choose a cutoff for the last recorded access. A tab can still be uploading a file or holding a draft.
- Keep personal tab lookup in a separately authorized search. A search match cannot serve as a tab control request.

## Filter by last access

To see which background tabs you last visited before a given time, run `omw call reading tabs '{"cmd":"inspect","lastAccessedBefore":1767225600000}'`. The cutoff is a positive Unix timestamp in milliseconds. Keep tabs whose `lastAccessed` is earlier than the cutoff. Skip the selected tab in each window. Count background tabs with a missing or invalid timestamp in `unknownLastAccessed`. Form duplicate groups from the remaining rows, even if `fields` omits the timestamp.

[Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/extension_tab_util.cc#L365-L371) reads the last active time of the tab’s web contents. Its [visibility handler](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/content/browser/web_contents/web_contents_impl.cc#L5419-L5425) updates that time when the contents become visible and the change counts as activity. [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-browser.js#L867-L869) reads the native tab’s access time. A [tab switch](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/tabbrowser/Tabbrowser.sys.mjs#L2074-L2077) updates both the new and the previous tab. The [selected tab](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/tabbrowser/content/tab.mjs#L479-L481) [reports the current time](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/tabbrowser/content/tab.mjs#L369-L371).

Use the results for inspection. The timestamp cannot tell whether a tab has unsaved work. Mute requests still require a list of tab IDs and a separate review.

## Preview and apply controls

```sh
omw call reading tabs '{"cmd":"preview","operation":"discard","tabIds":[14,18]}'
omw call reading tabs '{"cmd":"apply","previewId":"p3"}'
```

The extension displays a decision for each ID. Check the foreground tab of every window, pinned or audible state, active recording, dialogs, ongoing task commands and detectable edits or capture. Exclude known hazards. Skip a candidate when a required check is unavailable. Explain that even a page passing these checks may have unsaved application state. Require the user to approve the exact list in the extension.

Revalidate document identity, ownership and eligibility immediately before each operation. Consume approval once. For [discard](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/discard), read back the tab state and invalidate frame and element handles on success. Expire any [extraction cursor](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/134) for that document and mark pending diagnostic samples incomplete. A discarded tab still occupies a session slot. A later activation can reload the page. Report each ID as confirmed, skipped, failed or uncertain. Stop after an uncertain dispatch. Show the live state before proposing another operation.

Ship mute and unmute first, with an explicit target value. Add discard after both browsers pass the checks. Treat pinning as a layout change. If it would break task grouping, reject it before moving the tab. Use a new preview to reverse a confirmed mute or pin.

Exclude tabs reserved for a workspace restore, scheduled check or diagnostic run while that operation owns them. Check the reservation again at dispatch. If a tab has been released to the user or borrowed by another session since review, skip it. Never wake a discarded page to inspect its eligibility.

## Check audio after a disconnect

When applying a mute change, [Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/tabs/tabs_api.cc#L1460-L1465) passes an explicit state and the extension ID to the tab helper. In [web contents](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/content/browser/web_contents/web_contents_impl.cc#L2926-L2946), an actual change updates the audio stream and notifies observers. [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-tabs.js#L929-L933) checks the current state before asking the [native tab](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/tabbrowser/content/tab.mjs#L872-L889) to toggle audio and record the source of the change.

The connection can drop between the browser changing a tab and the caller receiving its result. If `apply` returns `outcome_unknown`, call `inspect` and check each tab’s `muted` field. Start a new preview with the same target state. The preview skips tabs that already match. It reports `unchanged` when the tab passes all earlier checks, including those for active and pinned tabs. Approve the remaining tabs in Settings.

## Keep profile tools separate

The following extensions to this design each need a separate setting, a capability result and a review of browser support. Granting tab controls leaves all three off.

| Tool       | First release                                                                                                                                                                           | Later work                                                                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Downloads  | List up to 25 records with opaque ID, basename, size when known, progress, state and time. Hide paths. Keep the [download action](../docs/content/docs/reference/actions.mdx) separate. | Pause or resume a selected transfer after checking its current state. Require confirmation before cancellation. Keep file deletion outside the action.                             |
| Site data  | Report origin, storage category, measurement scope and whether a size is an estimate. Cover only the selected origin of a held page.                                                    | Preview clearing an explicit category for one origin. If the browser can only clear a wider scope, reject the operation. Explain sign-out and local data loss before confirmation. |
| Extensions | Show the user a local inventory with name, version, enabled state and declared permissions where supported.                                                                             | Let the user select entries for a private export or compare two exports. Omit internal identifiers and update URLs by default. Keep enablement and removal in browser settings.    |

Cap inventory replies at 64 KiB. Bind pagination to a profile and the current grant. Omit filenames, extension lists and site details from logs. Provide a local clear control for cached observations. Separate browser-wide observations from metrics measured on an individual page.

## Trace a download to its source

Two editions of a manual can both arrive as `guide.pdf`. Let the user select a download by its time and size, then ask which page offered it. A [personal search](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/129) result can supply the same selection after the worker rechecks it.

```json
{
  "session": "reading",
  "action": "downloads",
  "args": { "cmd": "source", "id": "d7", "includeHistory": false }
}
```

Supply either an inventory `id` or a `searchRef` from a download result. Reject requests with both fields or neither. For example, `{"cmd":"source","searchRef":"s4","includeHistory":false}` selects a search match. Resolve the reference in its original snapshot, profile and session generation. A search reference requires the search grant as well as download inventory access. Check both again before returning details.

Use the browser's record identity and start time to recheck the selection. A transfer can make progress while the user decides. A missing record, a replacement or an expired selection returns `stale_result`. Keep the path and file contents private. If a required inventory or search grant was withdrawn, return `needs_permission`. History is optional. Losing that grant withholds only the nearby visits.

Distinguish three pieces of evidence.

- The transfer URL identifies the file request recorded by the browser. It may point to a temporary address.
- The recorded referrer can point to an intermediate page. Return it separately from the transfer URL.
- Nearby visits are candidates. Only include them with `includeHistory: true` and a fresh check of a separate history grant for this lookup. Check up to 100 URLs from the ten minutes before the download. For addresses revisited later, inspect at most 5,000 visit times across the lookup. Return at most three matches by host or filename, with the reason and time difference.

Show HTTP(S) origins by default. The extension can reveal a selected address for review before opening it. Omit private records, credentials and local files. Keep query strings and fragments out of the response. Looking up a source must never request the file again.

With no recorded referrer, return `referrer: null` even if one nearby visit matches. Report the history lookup as skipped, denied, limited or complete. Missing evidence leaves the source page unknown. A renamed file can be compared with its original download record only when the user can identify that record.

### Check the evidence

Download two files named `guide.pdf` from separate editions. Give the first a recorded referrer and the second only a nearby visit. Select the second record with `includeHistory: true`. The first edition's referrer must stay out of the result. Revoke history access and repeat with a fresh selection. The transfer details remain available, with the history lookup marked denied. Verify that the download count stays at two. Repeat through search. Remove the selected record while the other file is still listed. Expect `stale_result` with no details about the remaining file.

## Read the redirect chain

[Chromium’s download model](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/components/download/internal/common/download_item_impl.cc#L939-L962) reads the first and last URLs of the redirect chain separately. The [downloads adapter](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/downloads/downloads_api.cc#L339-L347) passes those values as `url` and `finalUrl` alongside the referrer. [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/downloads/DownloadCore.sys.mjs#L1784-L1808) stores a source URL and referrer information. Its [downloads adapter](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/extensions/parent/ext-downloads.js#L164-L175) reads the source URL and the original referrer. The tested Firefox build supplies no `finalUrl` for a redirected download.

Return only the HTTP(S) origin of each field. Keep `transfer` tied to `url` and set `finalOrigin` to `null` if the browser omits the final URL. The referring page and nearby visits are separate evidence. In the [history lookup](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/129), compare the visit time with the download start. If the reader revisits the page later, check the earlier visits to that URL.

## Implementation checks

Use disposable profiles with a playing tab, an editor, an already discarded page and a borrowed tab. Change focus between preview and approval, navigate one candidate and revoke the grant. Check each exclusion reason. Simulate a browser refusing discard and a lost response after a mute. Verify actual state before reporting success. For inventory, test unknown sizes, two same-name downloads and an origin that would require a wider deletion.
