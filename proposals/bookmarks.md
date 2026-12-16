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
2. An `apply` call names the approved ID. Recheck the grant, edit switch, parent order and affected records. Invalidate the plan on drift. Save a private recovery file with the affected records and destination order before writing. Abort on a failed backup.
3. Serialize edits per profile. Before each write, compare the live state with the expected state including earlier confirmed edits. Browser sync can still race this check. Read back the changed record and parent order before continuing.
4. Stop on the first failure. Report confirmed, failed, uncertain and unattempted entries separately. Consume the approval on first dispatch. After a lost reply, inspect the receipt and current tree. A second apply must never repeat a create.

Keep up to ten receipts for 24 hours, with IDs and outcomes only. Offer recovery files in extension settings with their expiry, location and a delete control. Default to local deletion after 24 hours. An explicit export belongs to the user. Recovery builds a fresh preview against current records. Recreated links can have new IDs.

## Review a large change

For restore, transfer and sync, show one complete list per destination. Cover at most 5,000 entries or 8 MiB per side. Validate the whole tree before approval. Let the user expand each folder and inspect every edit. Apply approval to exactly that ordered list. Divide execution into batches of at most 25 edits. A 600-link move needs 24 batches and one destination approval.

Expire unconfirmed previews after two minutes. Once all required approvals arrive, consume them together at dispatch. Recheck permissions and expected state at each batch boundary and before each edit. Resolve a new parent's ID from its confirmed creation. Stop on drift, cancellation, lost contact or the first failed edit. Preserve progress for inspection. Continuing requires a new preview of the remaining work.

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

Read the selected subtree from the snapshot. Compare it with the live profile by ID before examining paths and addresses. Show missing, moved, renamed and changed entries separately. An item moved outside the folder still exists. Leave it in place. Flag ambiguous matches, including a recreated folder with the same name. Let the user select a writable parent if the original parent is gone.

Default to adding confirmed missing entries in their saved order. Append them after existing children in a surviving folder. Preserve newer links and current edits. Show the exact destination for each item. Restore parents before children and record replacement IDs after each successful readback. A matching address in a different folder can serve a different purpose.

### Check a partial restore

Save a folder with two links, move one link elsewhere, then delete the folder and add a new sibling. The preview should recreate the folder and one link. Confirm that the moved link keeps its new location and the sibling keeps its position. Repeat the preview using the replacement IDs. It should propose zero creates.

## Copy a folder once

Import a selected folder export into a new folder in a separately selected profile. Validate the schema, depth, size, entry count and URL schemes before preview. Map source IDs to new IDs. Report separators and unsupported items. Leave source records in place.

## Implementation checks

Use disposable Chrome and Firefox profiles. Verify tree order with duplicate folder names and nonnumeric IDs. Move a link in both directions within one folder. Edit the destination from another window between preview and apply. Deny the backup write, revoke access, interrupt a create after dispatch and try the same approval twice. Compare the restored folder by title, address and order after importing it into the other browser.
