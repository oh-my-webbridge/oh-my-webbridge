# Find a page across personal browser records

Design proposal · read-only search

A reader remembers the title of a paper but cannot remember whether they saved it, left it open or downloaded it. Ask one paired profile to search specific sources and show where each match came from. The existing [tab and history actions](../docs/content/docs/reference/actions.mdx) keep their session and navigation semantics.

## Query and result

```json
{
  "session": "reading",
  "action": "search",
  "args": {
    "query": "orchards",
    "sources": ["bookmarks", "tabs", "history", "downloads", "reading_list"],
    "limit": 10
  }
}
```

Require a query of 1–256 Unicode code points after trimming and an explicit, nonempty set of sources. Return 1–50 rows per page, default 10, or an empty list when nothing matches. Apply exact hostname and UTC date filters before grouping results. Reject unsupported filters per source. If a row lacks a required field, exclude it and report the gap for that source.

```json
{
  "items": [
    {
      "title": "Orchards",
      "url": "https://example.org/field",
      "shortened": false,
      "matches": [
        { "source": "bookmarks", "id": "b4" },
        { "source": "tabs", "id": "t8" }
      ]
    }
  ],
  "sources": {
    "bookmarks": "complete",
    "tabs": "complete",
    "history": "needs_permission",
    "downloads": "limited",
    "reading_list": "unsupported"
  },
  "partial": true,
  "nextCursor": null
}
```

Here the available rows fit on one page. The downloads adapter hit a scan limit, so the caller can narrow the query. A null cursor only means the current snapshot is exhausted.

## Choose sources in the extension

The [Chrome](../extension/manifest.json) and [Firefox](../extension/manifest.firefox.json) manifests already list tabs and downloads. Make personal search a separate, default-off setting per source, including those two. Request additional permissions from a [user action](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/permissions/request) in the extension. Keep access revocable and display the selected profile. The CLI can report missing access.

| Source       | Read scope and next step                                                                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bookmarks    | Search titles and HTTP(S) addresses. Folder paths require a separate field selection.                                                                                                    |
| Tabs         | Match normal windows by title and URL. Show a window label and audible or discarded state when available. Borrowing still requires explicit user designation and a live ownership check. |
| History      | Query recent visits in a bounded interval, default 7 days, maximum 90 days. Keep the tab's back and forward list separate.                                                               |
| Downloads    | Match the basename and source URL. Omit local directories and file content. Return state and time when available.                                                                        |
| Reading list | Check for a supported [reading list API](https://developer.chrome.com/docs/extensions/reference/api/readingList). Include read state if available.                                       |

Use only the selected profile's browser APIs. Exclude private windows, internal schemes and URLs containing credentials. Hide queries and fragments from displayed URLs by default. Mark shortened URLs and give each distinct destination a separate opaque reference. Opening a full URL requires a reviewed selection. Treat titles and filenames as untrusted text.

## Bound the search

1. The worker queries allowed sources independently under one deadline. Inspect at most 200 candidates per source. For APIs that return whole collections, impose a collection limit before sorting or caching and report `limited`. A browser call may itself materialize a larger array.
2. Group exact serialized HTTP(S) URLs before display redaction. Preserve query strings, fragments and each contributing source in the group. Rank exact title matches first, then prefixes, then substrings. Break ties by most recent known time, then stable source order and ID.
3. Keep at most 256 KiB of projected rows per snapshot and four snapshots per profile for 60 seconds in worker memory. A cursor binds the snapshot to its session generation, profile, query, filters and grants. Eviction, worker restart or changed grants produce `stale_cursor`. Never restart at page one implicitly.
4. Report `partial` for denied, unavailable, failed or limited sources. If all sources fail, return `search_unavailable` with source states. A complete empty result means all selected sources completed. Omit query text and rows from diagnostics.

## Follow a result

Resolve a selected reference in the same session while its snapshot is live. Recheck the source record before returning details. If the tab navigated or the entry disappeared, return `stale_result`. A result can point to a visit, a saved link and an open tab at once. Require a specific source for the next operation.

For a download, the caller passes the search reference to [download source lookup](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/133) as `searchRef`. The worker resolves it from the live search snapshot, checks download inventory access and compares the original record again. An expired snapshot or a different session generation returns `stale_result`. Never match a replacement by filename. History access for search covers only the search query.

Two results can display the same shortened address. Keep their references separate and show the full destination in the extension before the user selects one. Withhold the address if the source grant expired.

Keep source-specific operations separate from search. A history detail can list visits to one selected address in the original interval. A reading list detail can show when a link was saved. Adding a link, setting an explicit read state or removing an entry would require a separate edit grant and confirmation of the exact address. Read back the resulting state after each write. A lost reply requires inspection before another change.

## Suggest pages to bookmark

A dashboard refreshed 80 times on Monday can outrank a guide opened on six different days. For a bookmark suggestion, count the days. Use a separate read-only action so a caller can ask for suggestions without changing the query rules above.

```json
{
  "session": "reading",
  "action": "bookmark_suggestions",
  "args": { "days": 30, "minDays": 3, "limit": 10 }
}
```

Require the user to enable suggestions and grant both history and bookmark access in the selected profile. The extension computes the list locally. Return only the selected candidates, their distinct day counts and the interval covered. Keep the visit log in the browser.

Default to 30 days, a minimum of three distinct days and ten rows. Require integer values with `1 <= minDays <= days <= 90` and `1 <= limit <= 20`. Count the requested number of complete calendar days in the local time zone captured at the start of the scan. Exclude today. Count each address once per day, even across a clock change. Rank by days visited, then latest visit and finally address. A visit establishes activity. It cannot establish intent.

Use exact HTTP(S) addresses. Skip URLs with credentials, queries or fragments and allow users to exclude sites. Keep a site's home page and a frequently visited tool on that site separate. Exclude exact matches anywhere in the accessible bookmark tree. Only show a proposed folder if the user enabled path access. A folder containing other pages from the same host is a suggestion the user can change.

Inspect at most 200 candidate addresses, 5,000 visit records and 2,000 bookmark nodes per scan. Return up to 20 rows. Flag incomplete history and label counts as lower bounds. If bookmark coverage is incomplete, withhold unverified candidates. If either grant is revoked, discard the result. Offer a narrower history interval when the history scan hits its limit.

### Check the ranking

Use a seven-day sample with a three-day minimum. Give the dashboard 80 visits on one day, a guide six visits on six days and a saved page visits on all seven days. Only the guide qualifies. Save it from another window before accepting the suggestion. A fresh membership check must drop it from the edit preview.

Give each suggestion a reference valid for 60 seconds in the originating session. After the user chooses a folder, pass the selected reference to [bookmark review](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/130). Recheck both grants, the exact address and bookmark coverage. If another window already saved the page, omit that edit. Dismissing a suggestion leaves history and bookmarks unchanged.

## Visit timestamps

A reader visits a guide on Monday and again on Friday. A search for Monday must still return the guide. Firefox Places [filters individual visits](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/places/nsNavHistory.cpp#L2019-L2031) but [selects the page’s last visit](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/places/nsNavHistory.cpp#L875-L889). Chromium’s [history backend](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/components/history/core/browser/history_backend.cc#L3050-L3068) attaches each matching visit to the URL row. Both the [Chromium adapter](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/history/history_api.cc#L71-L90) and the [Firefox adapter](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-history.js#L47-L69) expose separate timestamps for the URL and its visits.

Use the URL timestamp when it falls inside the requested interval. Otherwise inspect the visits for that URL and rank it by the latest visit at or after `start` and before `end`. Stop inspecting visits after 5,000 records across the search and report `limited` if any remain. The [dual-browser test](../tests/e2e-dual.test.mjs) revisits an address after the interval and checks that an earlier search still finds it.

## Implementation checks

Start with bookmarks and tabs, then add history, downloads and the reading list independently. Test the same fixture in both browsers with separate grants. Cover matching titles across two windows, duplicate URLs, two addresses differing only by fragment, a download with a private path and an unavailable source. Revoke a grant during paging and check that cached rows become inaccessible. Verify that a search leaves the focused window, session tab set and every source record unchanged.
