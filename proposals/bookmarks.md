# Review bookmark edits before applying them

Design proposal · browser extension and local export

A folder contains two copies of a guide. One is in the wrong place. A user should be able to see both paths, move one bookmark and check the exact result before deciding what to remove. Browser sync can propagate any edit to other devices.

## Browse a folder first

Expose a `bookmarks` action on the selected profile. Ask for optional bookmark access from extension settings. The [browser permission](https://developer.chrome.com/docs/extensions/reference/api/bookmarks) also allows edits, so OMW must enforce its own read-only default. Keep the edit switch separate from the read grant.

```json
{
  "session": "library",
  "action": "bookmarks",
  "args": { "cmd": "children", "parentId": "42", "limit": 25, "foldersOnly": true }
}
```

| Command                    | Result and limits                                                                                                                                                                                                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roots`, `children`, `get` | Return opaque string IDs, parent, kind, title, index and available dates. Ask the browser for [direct children](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/bookmarks/getChildren) in display order. Discover roots on each platform. |
| `tree`, `recent`, `search` | Use a folder scope for traversal, depth 1–5, pages of 1–100 entries and a 64 KiB response cap. Include paths or full addresses only when selected.                                                                                                                   |
| `stats`, `duplicates`      | Count folders and links separately. Group by exact stored address, including query and fragment. Return every matching ID and path.                                                                                                                                  |
| `export`                   | Preview counts and blocked entries. After user confirmation, stream a versioned JSON file to a new private local path through the daemon. Report bytes and record count.                                                                                             |

Walk at most 2,000 nodes per interactive scan. Mark incomplete counts and include a reason. Tie cursors to the folder, filters, profile and current revision for one minute. Restart the scan after a change. Never turn a partial duplicate group into an automatic deletion. Only a separate user request can visit links to check availability.

A [bookmark suggestion](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/129) can start a create preview. Resolve it before its 60-second expiry. Check the entire accessible tree for that exact URL. Withhold the suggestion if coverage is incomplete. After review, the edit plan holds the approved address and folder. Recheck grants and membership immediately before creating the link. An intervening save invalidates the plan. Explicitly requested duplicates remain possible in ordinary edits.

## Move one bookmark

```json
{
  "session": "library",
  "action": "bookmarks",
  "args": {
    "cmd": "preview",
    "edits": [{ "op": "move", "id": "b7", "parentId": "f3", "index": 0 }]
  }
}
```

The worker resolves both paths, checks writability and shows the original and proposed order. The proposed index refers to the destination after removing the moving entry. Reject cycles, protected roots, managed nodes, repeated targets and moves into a destination that another edit changes. Limit a manual edit plan to 25 edits. Support create, rename, HTTP(S) URL updates, moves and removal of individual links or empty folders.

1. Keep the plan in the worker for two minutes. Bind it to this profile, session instance and exact before/after values. Return a preview ID. Only the extension review screen can approve the plan.
2. An `apply` call names the approved ID. Keep approval local to the extension. Recheck the grant, edit switch, parent order and affected records. Invalidate the plan on drift. Save a private recovery file with the affected records and destination order before writing. Abort on a failed backup.
3. Serialize edits per profile. Before each write, compare the live state with the expected state including earlier confirmed edits. Browser sync can still race this check. Read back the changed record and parent order before continuing.
4. Stop on the first failure. Report confirmed, failed, uncertain and unattempted entries separately. Consume the approval on first dispatch. After a lost reply, inspect the receipt and current tree. A second apply must never repeat a create.

Keep up to ten completed receipts for 24 hours, with IDs and outcomes only. Reserve a separate slot for one active operation per profile. While a write is uncertain, block other edits until reconciliation or explicit abandonment. Offer recovery files in extension settings with their expiry, location and a delete control. Delete recovery files after 24 hours by default. Stop an active plan before its backup expires. If a receipt or backup is lost, require a new comparison before further edits. An explicit export belongs to the user. Recovery builds a fresh preview against current records. Recreated links can have new IDs.

## How browsers apply edits

Move A to index 2 in a folder containing A, B, C and D. The preview shows B, C, A, D. The [Chromium extension API](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/bookmarks/bookmarks_api.cc#L737-L749) forwards the insertion position to [BookmarkModel::Move](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/components/bookmarks/browser/bookmark_model.cc#L582-L593), which subtracts one for forward moves within the same folder. Send 3 to Chrome. The [Firefox extension API](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-bookmarks.js#L394-L413) passes the position to Places. Places [adjusts end positions](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/places/Bookmarks.sys.mjs#L857-L867) and [shifts the intervening siblings](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/places/Bookmarks.sys.mjs#L2007-L2033) around the final index. Send 2 to Firefox. Both browsers take the requested position for moves between folders.

When only one profile changes a link’s title and URL, show both values in a single `update` on the other side. Keep both approvals mandatory, even when one preview has no edits. [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-bookmarks.js#L421-L437) passes the two fields to Places together. [Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/bookmarks/bookmarks_api.cc#L812-L826) sets them separately within one extension call. Read back both fields and the sibling order before confirming the edit. Stop on a mismatch and inspect the receipt before proceeding.

## Review a large change

For restore, transfer and sync, show one complete list per destination. Allow at most 5,000 nodes, 5,000 edits and 8 MiB of serialized plan data per side. Use the same node and byte limits for a complete snapshot. A large operation reads beyond the interactive scan limit only for the selected folders with explicit permission. Reject a partial scan. Validate the whole tree before approval. Let the user expand each folder and inspect every edit. Approval covers exactly that ordered list. Divide execution into batches of at most 25 edits. A 600-link move needs 24 batches and one destination approval.

Keep one pending plan per profile for up to ten minutes. Start a shared two-minute confirmation window when the user approves the first list. The earlier deadline applies. Recheck the source revisions at each approval. Once all required approvals arrive, consume them together at dispatch. Recheck permissions and expected state at each batch boundary and before each edit. Resolve a new parent's ID from its confirmed creation. Stop on drift, cancellation, lost contact or the first failed edit. Preserve progress for inspection. Continuing requires a new preview of the remaining work.

### Finish a batch under the command deadline

For a restore or an import from a saved export, reserve the destination profile and check its session. For sync, reserve both profiles in stable pairing order and use the [two-session routing rules](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128). If either profile is busy, release any partial reservation. Manual edits and file repairs use the same per-profile reservation.

Use the preview ID to look up the operation even if the first reply is lost. Return the operation ID as soon as the daemon accepts the plan. The daemon issues each batch as a separate worker command under the [normal timeout](../docs/content/docs/sessions.mdx). Before each write, the worker records the plan revision and ordinal with the daemon and waits for acknowledgement. If the record cannot be saved, stop before writing. Update it with the browser ID and confirmed result after readback. A status request reads progress without advancing it. A repeated apply returns the existing operation status while its receipt exists. Reject an unknown or expired plan.

Before each write check cancellation, all participating session generations and the expected state on each participating side. A timeout after dispatch leaves the current ordinal uncertain. Stop the entire operation. On restart, compare the recorded parent, position and expected values with the live tree. If two identical new links could satisfy a lost create, ask the user to identify it. Keep the operation blocked until the ambiguity is resolved or the plan is abandoned. Abandoning a plan leaves confirmed edits in place and requires a fresh comparison.

## Restore a folder from an earlier version

A user deletes a folder on Monday and saves a new article on Tuesday. Restoring Monday's entire tree would also discard Tuesday's article. Keep the recovery scope visible from the first preview through the final readback.

Offer an explicit snapshot of a selected folder and an optional daily snapshot while its profile is connected. Store up to seven complete versions per folder in private local files, with a shared 32 MiB limit per profile. Each version records the profile, time, root, node IDs, parent IDs, sibling order, titles and addresses. Show which folders have history and when the last snapshot succeeded. Keep a full snapshot separate from the 24-hour recovery file for an edit.

Validate each snapshot before publishing it. Reject incomplete walks, invalid parents, cycles and duplicate IDs. A failed capture leaves the last complete version available. Rotate the oldest version of that folder only after a successful replacement. If the profile budget still runs out, pause capture and let the user decide which versions to remove. Delete managed copies on unpairing or withdrawal of snapshot access.

```json
{
  "session": "library",
  "action": "bookmarks",
  "args": { "cmd": "restore_preview", "versionId": "v5", "folderId": "f3", "into": "f1" }
}
```

Read the selected subtree from the snapshot. Compare it with the live profile by ID before examining paths and addresses. Show missing, moved, renamed and changed entries separately. An item moved outside the folder still exists. Leave it in place. Flag ambiguous matches, including a recreated folder with the same name. Let the user select a writable parent if the original parent is gone. Look up saved IDs outside the selected subtree only with permission. If that lookup is unavailable, report the entry as unresolved. A short scan cannot prove deletion.

Default to adding confirmed missing entries in their saved order. Append them after existing children in a surviving folder. Preserve newer links and current edits. Show the exact destination for each item. Restore parents before children and record replacement IDs in the snapshot's local restore record after each successful readback. Consult that mapping on later previews and expire it with the snapshot. A matching address in a different folder can serve a different purpose.

### Check a partial restore

Save a folder with two links, move one link elsewhere, then delete the folder and add a new sibling. The preview should recreate the folder and one link. Confirm that the moved link keeps its new location and the sibling keeps its position. Repeat the preview using the replacement IDs. It should propose zero creates.

## Copy a folder once

Import a selected folder export into a new folder in a separately selected profile. Validate the schema, depth, size, entry count and URL schemes before preview. Map source IDs to new IDs. Report separators and unsupported items. Leave source records in place.

## Synchronize two folders in both directions

A reader saves articles in Chrome and sorts them in Firefox. Pair one folder in each browser. Both sides can contribute changes. Show two previews, one for each destination, and ask the user to approve each before writing either side.

```json
{
  "session": "library",
  "action": "bookmarks",
  "args": { "cmd": "sync_preview", "pairId": "p4" }
}
```

The user chooses the two profiles and roots in the extension. Start in the first profile's session. The daemon creates a temporary session in the second profile, coordinates the two reads and holds the plan. Workers check the local grants, folder revisions and approved edits. Keep the paired folders disjoint from other sync pairs. Require both profiles online and both scans complete. Exclude protected nodes, browser pages and local file links from the sync plan. Report their counts without copying local paths.

### Match records across runs

On the first run, suggest pairs for unique exact addresses under corresponding folders. Compare full URLs locally, including query and fragment. Require confirmation for initial matches and for same-name folders. Keep intentional duplicates separate. A match links two profile-local IDs. Show differing titles and orders as conflicts even on the first run. For new items, show the resulting order in both folders. If both sides added a link in the same position, propose the first profile's addition followed by the second's. Let the user change the order before approving either preview.

After both sides verify a change, save the two IDs and the agreed title, address, parent and order in a private local record. Keep it only while the folder pair is enabled. Compare each side with that record on the next run. Losing the record requires a new matching review.

| Change since the last agreement        | Proposed result                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| One side adds, renames or moves a link | Preview the corresponding edit on the other side.                                                                   |
| Both sides make the same change        | Record agreement after readback. Skip the write.                                                                    |
| Both sides change a link differently   | Show the previous value and both current values. Choose either version, keep both or defer.                         |
| An entry disappears on one side        | Ask whether to restore it, remove its counterpart or stop tracking it. A move outside the paired root needs review. |
| One side deletes what the other edits  | Preserve the surviving copy until the user chooses a resolution.                                                    |

Defer a folder conflict together with its dependent moves. Show competing sibling orders explicitly. Keep unresolved entries on their previous comparison record. A decision to stop tracking an item must also exclude its remaining ID from future suggestions for this pair. Propagate a folder deletion only after reviewing its children individually. Remove a folder only when empty.

### Approve and reconcile

Give the two previews a shared revision. Show creates, edits, moves, removals and unresolved items per destination. Any change to a resolution invalidates both approvals. Show an empty side too. After both approvals and before the first write, recheck both folder trees and save recovery files on both sides. A refusal, timeout or stale preview cancels the plan.

Apply the approved lists in a fixed profile order. Each side can succeed independently. If the second profile disconnects, report exactly what the first confirmed. Save the outstanding IDs and expected results. Reconcile both live trees on reconnect before offering a fresh pair of previews. A missing acknowledgement must never cause a duplicate create. Advance the comparison record only for entries confirmed on both sides.

### Check a second run

Start with shared link A. Chrome adds B after A and Firefox adds C after A. With Chrome first, both lists should end in the order A, B, C. Each preview should add one link. Approve only Chrome and verify that both trees stay unchanged. Approve Firefox and verify three links on each side. Run again and expect two empty previews. Rename the same link differently in both browsers. Resolve the conflict, change the source after approval and verify that both approvals expire. Repeat with a disconnect between writes. Interrupt a create before the new ID reaches the daemon. Add an identical link from another window. Expect an unresolved entry and zero automatic retries. Cancel a 600-link move after batch 12 and check that the next preview contains only the remaining 300 moves.

## Check an interrupted sync

Chrome approves a preview and then loses the connection. Firefox cancels the sync. The disconnected profile can miss that cancellation and still display its approval on reconnect.

The browsers store session data for the extension. [Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/extensions/browser/api/storage/session_storage_manager.cc#L306-L325) keys writes and removals by extension ID and [clears the data on extension unload](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/extensions/browser/api/storage/session_storage_manager.cc#L368-L373). [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/extensions/parent/ext-storage.js#L342-L360) passes the extension to the session store. OMW must retire the review when its own connection ends.

Bind each preview to both connections and the original task. Cancel the preview if either profile disconnects or the caller closes that task. On reconnect, discard the previous sync approval and release the empty task that the daemon opened in the other profile. Keep ordinary tasks even when their names follow the same pattern.

Once writes begin, stop before the next edit. Keep each confirmed ID and identify any edit that still needs an acknowledgement. A repeated request for the same preview returns the receipt. Check the affected folder before preparing another sync.

## Check the selected folder

Sync two small folders named Guides. Each profile also has an Archive with 2,001 links. Saving a note in Archive leaves the previews valid. Moving Guides under a different parent with the same name invalidates both approvals.

[Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/bookmarks/bookmarks_api.cc#L393-L414) enumerates the selected node’s children. [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-bookmarks.js#L327-L330) calls `getTree(id, true)`. Its [Places adapter](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-bookmarks.js#L73-L81) requests the subtree before returning the direct children. A deeply nested selection can still take time to read in Firefox.

Show the folder path and ID in each profile. Compare ancestor IDs and titles as well as the order and contents of the direct entries. Count subfolders and skipped links because they occupy positions in the folder. Check the 2,000-entry and 2 MiB limits before approving a sync and after each proposed edit. Manual edits can span folders and still require a complete inventory.

## Implementation checks

Use disposable Chrome and Firefox profiles. Verify tree order with duplicate folder names and nonnumeric IDs. Move a link in both directions within one folder. Edit the destination from another window between preview and apply. Deny the backup write, revoke access, interrupt a create after dispatch and try the same approval twice. Compare the restored folder by title, address and order after importing it into the other browser.
