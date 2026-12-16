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

The worker resolves both paths, checks writability and shows the original and proposed order. The proposed index refers to the destination after removing the moving entry. Reject cycles, protected roots, managed nodes, repeated targets and moves into a destination that another edit changes. Limit a plan to 25 edits. Support create, rename, HTTP(S) URL updates, moves and removal of individual links or empty folders.

1. Keep the plan in the worker for two minutes. Bind it to this profile, session instance and exact before/after values. Return a preview ID. Only the extension review screen can approve the plan.
2. An `apply` call names the approved ID. Recheck the grant, edit switch, parent order and affected records. Invalidate the plan on drift. Save a private recovery file with the affected records and destination order before writing. Abort on a failed backup.
3. Serialize edits per profile. Before each write, compare the live state with the expected state including earlier confirmed edits. Browser sync can still race this check. Read back the changed record and parent order before continuing.
4. Stop on the first failure. Report confirmed, failed, uncertain and unattempted entries separately. Consume the approval on first dispatch. After a lost reply, inspect the receipt and current tree. A second apply must never repeat a create.

Keep up to ten receipts for 24 hours, with IDs and outcomes only. Offer recovery files in extension settings with their expiry, location and a delete control. Default to local deletion after 24 hours. An explicit export belongs to the user. Recovery builds a fresh preview against current records. Recreated links can have new IDs.

## Transfer between browsers

Start with a selected folder export. Import into a new folder in a separately selected profile. Validate schema, depth, total size (8 MiB), URL schemes and entry count (5,000) before preview. Map source IDs to new IDs. Report separators and unsupported items. Split approved work into batches of at most 25 and stop at the first incomplete batch. Leave source records in place.

## Implementation checks

Use disposable Chrome and Firefox profiles. Verify tree order with duplicate folder names and nonnumeric IDs. Move a link in both directions within one folder. Edit the destination from another window between preview and apply. Deny the backup write, revoke access, interrupt a create after dispatch and try the same approval twice. Compare the restored folder by title, address and order after importing it into the other browser.
