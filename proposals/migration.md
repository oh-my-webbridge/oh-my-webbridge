# Check what reached the other browser

Design proposal for a read-only migration report

A reader copies a project folder from Chrome to Firefox. Both browsers show four entries. One Firefox entry is a personal note, and one Chrome entry opens a browser settings page. The counts match even though the reader cannot use the same four links in Firefox.

## Pick two profiles and a scope

Select the source and destination independently in the extension. Require approval on each side for the categories and folders to compare. The daemon coordinates a read in each profile's own session using the [profile selection proposal](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128). Show both aliases and the time of each read. Abort on an ambiguous pairing. If one profile goes offline, mark its categories unavailable. Bind the request's session to the source. Resolve the destination to a separate temporary task. Reject two aliases for the same pairing or a source that conflicts with an existing binding. Show a local review of the selected folders before either profile shares records.

```json
{
  "session": "move",
  "action": "migration",
  "args": {
    "cmd": "compare",
    "source": "desk",
    "destination": "study",
    "categories": ["bookmarks"],
    "folders": [{ "from": "c4", "to": "f9" }]
  }
}
```

Read only the approved categories. Keep the source and destination grants independent. Limit a comparison to 5,000 items and 8 MiB per side. Report a truncated scan as incomplete. Cap result pages at 50 items or 64 KiB. Finish both reads before releasing the temporary task. Keep a frozen report in daemon memory for up to five minutes, bound to the calling session generation and both pairings. Discard it when the caller closes or either grant is withdrawn. Recheck both grants before returning each page. If a grant cannot be confirmed, withhold the page.

## Count what the reader can verify

Compare records within the selected folders. With separate permission, prefer confirmed bookmark pairs from [folder sync](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/130). Use a confirmed pair only when both IDs still belong to the selected folders. For other links, match each unique exact address within corresponding relative paths once. Compare folder names under already matched parents. A different path alone cannot establish a move. Preserve query strings and fragments during matching and hide them in the report. Treat ambiguous duplicate matches as unresolved. IDs belong to the browser that issued them.

| Category         | Comparison                                                             | What needs separate review                            |
| ---------------- | ---------------------------------------------------------------------- | ----------------------------------------------------- |
| Bookmarks        | Title, address, folder and sibling order                               | Browser pages, local file links and conflicting edits |
| Saved workspaces | Approved group names, page order and repeated destinations             | Unsupported grouping or a page that requires sign-in  |
| Extensions       | Identifiers with a verified cross-browser mapping                      | A similar name alone leaves the match unresolved      |
| Reading list     | Address and read state when available on both sides                    | An unavailable list leaves coverage unknown           |
| Site preferences | User-selected settings exposed by both browsers for the selected sites | A setting with different meanings in each browser     |

Keep a revision for each side of a comparison. If a folder changes while it is being read, mark the scope incomplete. For a source without revisions, compare a second bounded read and label the result with the observed interval. Leave unstable records unresolved. Two profile reads can observe different moments.

For a complete scan, classify each source record once as matched, different, missing, incompatible or unresolved. Reserve incompatible for a known browser limitation. A local file link awaiting a [directory check](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/137) is unresolved. Count unmatched destination entries separately. A record that could match either of two duplicates stays unresolved on both sides. Count each destination record at most once.

Only report a missing record after a complete destination scan. Only report a destination-only record after a complete source scan. With partial coverage, mark affected totals unknown and return the observed counts and reason. A denied category has unknown coverage. A match confirms stored metadata. Opening a page, checking a file or testing an extension requires a separate user decision.

## Recheck after a transfer

For the four-entry example, two articles match. The third has a different title in Firefox. The browser settings page is incompatible. Firefox also contains the personal note.

```json
{
  "category": "bookmarks",
  "coverage": "complete",
  "sourceCount": 4,
  "destinationCount": 4,
  "totals": {
    "matched": 2,
    "different": 1,
    "missing": 0,
    "incompatible": 1,
    "unresolved": 0,
    "destinationOnly": 1,
    "destinationUnresolved": 0
  }
}
```

A user can take selected differences to a separate bookmark preview or [workspace copy and restore](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/132). Resolve the selection again by profile and revision. The receiving operation builds its own plan and asks for approval. A report ID cannot authorize writes or navigation. Reread both sides after the operation. If the source changed in the meantime, show which records changed and retire the old comparison. Keep the destination's personal note in the new report.

## Identify the approved folder

Choose a folder inside the bookmarks bar or another built-in folder on each side. [Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/bookmarks/bookmarks_helpers.cc#L115-L128) labels the bookmarks bar, other bookmarks, mobile and managed folders with `folderType`. [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-bookmarks.js#L87-L105) returns a parent ID for every item except the tree root. [Places](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/places/PlacesUtils.sys.mjs#L1410-L1419) recognizes the toolbar and menu as roots. Follow the parent IDs and reject a direct child of the tree root before requesting approval for that folder.

Two sibling folders can both be called Shelf. Moving Project from one to the other leaves the same names in the path. Show both profile IDs and the local folder ID during approval. Before returning a page, recheck each profile alias and the names and IDs along each approved path. A move to the other Shelf requires a new comparison. An edit inside Project leaves the existing pages frozen.

[Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/bookmarks/bookmarks_api.cc#L453-L471) resolves the requested subtree by node ID. Its [bookmark helper](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/bookmarks/bookmarks_helpers.cc#L76-L90) returns the parent ID and the position exposed to extensions. [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-bookmarks.js#L45-L68) maps Places GUIDs to extension IDs and parent IDs. [Places](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/places/PlacesUtils.sys.mjs#L1830-L1845) orders descendants by level, parent and position. Use IDs within each profile. Across profiles, match unique names or addresses under an already matched parent. Count ambiguous branches on both sides before reporting any destination-only records.

## Reconnect after an interrupted comparison

If the destination disconnects, its worker can miss the command that closes the temporary task. An extension can also lose its in-memory review when [Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/content/browser/service_worker/service_worker_version.cc#L653-L669) stops the worker or [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/extensions/parent/ext-backgroundPage.js#L1127-L1139) suspends the background page.

Mark the temporary destination when the worker first binds its session. Omit that empty session from the inbox recipient list. Before advertising sessions on a new connection, discard the previous approval and retire empty comparison tasks. Keep the original caller and ordinary tasks, including ones with similar names. Start a new comparison with fresh approvals on both sides.

Retire the report when either connection closes. Tell the remaining profile to dismiss its review, even if nobody requests another page.

A task can request a read-only comparison while a [two-way sync](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/130) awaits approval. The sync and the comparison each have their own approval and temporary destination task. A second comparison in the opposite direction returns `busy`. Closing the caller ends both reviews. A new task with the same name must request fresh approvals.

## Match an edited bookmark by ID

A reader updates the chapter link in one browser. The old URL still appears in a second bookmark. An address lookup alone can match the wrong copy. [Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/components/bookmarks/browser/bookmark_model.cc#L754-L784) updates the URL on the existing bookmark node. [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-bookmarks.js#L421-L438) passes the bookmark GUID to Places, which [updates the page reference](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/places/Bookmarks.sys.mjs#L1996-L2005) on the [row with that GUID](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/places/Bookmarks.sys.mjs#L2122-L2130).

Pass the saved `pairId` to `compare` with the same two folders in either direction. Both profiles must explicitly approve using the last sync for this report. Read the saved IDs only after both approvals. Give each confirmed pair priority over an address match while both bookmarks are direct web links in their original folders. Match the remaining records by folder and address as usual.

Return `via: "sync"` for a match by ID and include `url` in `fields` when the address changed. Keep the addresses out of the report. Forgetting the pair or changing its saved matches invalidates later pages.

## Acceptance cases

Run the example in both directions. Add a second copy of an article in another folder and move a bookmark between reads. Deny one category, stop a scan early and disconnect the destination. Check that each gap remains visible and that a report alone creates no tabs, changes no settings and writes no records to either browser. Stop the source scan before the personal note could be matched. Its destination-only status must now be unknown. Revoke the destination grant between report pages and verify the next page is withheld.
