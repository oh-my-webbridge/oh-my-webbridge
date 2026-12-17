# Save and reopen a task workspace

Design proposal · session tabs and windows

A researcher wants to close a task on Friday and reopen the same references on Monday. Save a reviewed list of destinations and their order. Opening those addresses again starts a fresh visit. Form contents, scroll state, navigation stacks and authenticated browser state stay with the original tabs.

## Capture a group

```sh
omw call research workspace '{"cmd":"preview","tabIds":[12,15],"name":"Orchards"}'
omw call research workspace '{"cmd":"save","previewId":"p9"}'
omw call research workspace '{"cmd":"list"}'
```

Start with explicit IDs of [session-owned tabs](../docs/content/docs/sessions.mdx). Let users select personal tabs in the extension for a separate link-only export. A borrowed tab requires the same explicit selection. Capturing it cannot move, close or take ownership of the original.

Show each title, origin, URL, group and order in the extension. Reject private tabs, internal schemes and URLs containing credentials. Flag query strings and fragments for review. Let the user omit a page or approve its exact address. Recheck tab identity and address after review. A changed page invalidates the preview.

Each version 1 record stores one group and its pages in order.

```json
{
  "version": 1,
  "id": "w4",
  "revision": 2,
  "name": "Orchards",
  "group": "Field notes",
  "pages": [
    { "url": "https://example.org/field", "title": "Field notes" },
    { "url": "https://example.org/maps", "title": "Maps" }
  ]
}
```

Store snapshots in profile-local extension storage. Bind a workspace ID to its source pairing. A later session in that profile needs workspace access and must select the saved revision. Bind each save or restore approval to the current session generation. A reused name cannot carry approval forward. Replacing a named workspace needs the expected revision and explicit confirmation. Limit each snapshot to 32 pages and 64 KiB, each profile to 20 snapshots. Show storage use and a delete control. Clear records on unpairing. List metadata only until the user selects a record.

## Restore into a fresh session

```sh
omw call monday workspace '{"cmd":"plan","id":"w4","revision":2}'
omw call monday workspace '{"cmd":"restore","planId":"r8"}'
omw call monday workspace '{"cmd":"status","planId":"r8"}'
```

1. Validate the entire record, browser capabilities, ownership, destination and [32-tab limit](../docs/content/docs/sessions.mdx). Require a session holding zero owned or borrowed tabs. Show the full ordered destinations and groups in the extension. Return only origins, group sizes and ordinals to the caller until approved. Call out exact duplicates and unsupported grouping. Preserve duplicates unless the user removes one.
2. Require approval of the displayed plan in the destination profile. Bind it to that session instance and revision for two minutes. Opening links can contact external sites. Recheck the plan and capacity before dispatch. Consume approval once, reserve the empty session for this restore and refuse other tab changes until the restore stops. Keep `close_session` available to cancel work.
3. Open one owned background tab at a time with `navigate` and `newTab: true` for every ordinal. A later navigation with the default options would replace the current page. Begin with a single group. Support several groups only when the worker can track membership across release, worker restart and close. A user may choose a flattened plan before dispatch.
4. Record the result per ordinal. Distinguish tab creation from page readiness. On failure stop with the created tab IDs, uncertain ordinal if any and remaining entries. A lost acknowledgement requires inspection of the receipt and live session. Never repeat a whole restore automatically.

Return the plan ID before starting. Run each navigation as a separate command with its own deadline. Check cancellation and the session generation before each dispatch. Record the next ordinal before sending each navigation and save its tab ID as soon as creation is confirmed. Keep the receipt until session close. If the worker loses it during a restart, report `outcome_unknown` for a previously dispatched plan. Compare live ownership with known IDs. Equal URLs cannot identify an uncertain ordinal.

Once the user resolves any uncertainty, offer a new preview for unattempted or confirmed absent positions. This continuation may use a nonempty session only when its generation and remaining tab IDs match the receipt. If the receipt was lost, inspect the existing tabs before proposing a fresh restore in an empty session. Check capacity again, including borrowed tabs. Preserve already opened copies. Use [release_tabs](../extension/src/release-tabs.ts) to keep or close confirmed owned tabs. Inspect both `skipped` and `failed`. Closing the restored session leaves the saved workspace available.

## Windows and transfer

Add move, regroup, collapse and reorder operations for owned tabs after restore works. Explicitly select the destination task window and preserve focus.

Use [two paired sessions](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128) for a cross-browser copy. Approve the selected revision and exact links at the source. Preview the group mapping, names, order and storage cost at the destination. Save a distinct local record only after both approvals and a final revision check. Return the new workspace ID and revision. A [migration report](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/138) can compare these records before the user opens any page. Restoring the copy requires its own plan in the destination profile.

Treat a recently closed session as a separate, optional source of link suggestions. Offer a user-selected workspace at startup through an extension prompt. Changing browser startup preferences requires a separate product decision.

## Match tabs to the approved positions

A saved workspace contains A, B and a second copy of A. If the reader selects only the last page, the receipt contains `ordinals: [2]`. Pair `created[i]` and `opened[i]` with `ordinals[i]`. The `next` and `uncertain` fields index the selected list. This mapping survives a status check or a repeated restore and distinguishes copies with identical URLs.

OMW requests a background tab for each selected page. [Chromium’s tabs API](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/tabs/tabs_api.cc#L1146-L1157) forwards the active flag to [OpenTabHelper](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/open_tab_helper.cc#L186-L201), which chooses the navigation disposition. [Firefox’s tab browser](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/tabbrowser/Tabbrowser.sys.mjs#L3945-L3971) inserts the tab before creating its browser. Its [extension adapter](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-tabs.js#L808-L826) selects the tab only when requested and can return before the page loads. Record the new tab ID before navigation and confirm the open only after the task’s navigation command succeeds.

## Continue an interrupted restore

A task starts opening A, B and another copy of A. The connection drops after the browser records B’s tab ID. Check the task’s tabs and the receipt. Pass the previous `planId` to `plan` with the same workspace ID and revision. The next review offers only the third page, at ordinal 2. B may have loaded before the disconnect. Check it separately.

An interrupted navigation can leave a tab ID in the receipt after the tab closes. [Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/tabs/tabs_api.cc#L2130-L2146) observes the tab’s contents and [waits for destruction](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/api/tabs/tabs_api.cc#L2149-L2159) before acknowledging removal. For one tab, [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-tabs.js#L830-L836) calls [the tab browser](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/tabbrowser/Tabbrowser.sys.mjs#L6525-L6545), which can stop the removal. Keep the receipt and check the task’s current IDs independently.

Writing a setting during reconnect can also trigger a storage notification. [Firefox’s IndexedDB backend](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/extensions/ExtensionStorageIDB.sys.mjs#L352-L363) includes each written key in the change list. When [Chromium’s LevelDB store](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/components/value_store/leveldb_value_store.cc#L268-L287) builds a change list, it skips equal values. Keep attempted positions in the receipt and check current access for every new review. Revoking access invalidates a pending approval.

Require every confirmed tab and a recorded ID for each attempted position. Keep the interrupted tab if it still belongs to the task. Require the reader to check the existing tabs before approving the remaining selection. Recheck the task instance, revision, owned IDs and capacity. A second request for either plan returns its own receipt. A new task with the same name cannot continue the restore.

If the connection drops before the first open, offer the entire approved selection again. For example, positions `[1, 3]` keep their original numbers even if an earlier plan opened position 0. A restore can retain up to 32 earlier receipts. At that limit, return `storage_full` and leave the tabs and receipts intact.

## Implementation checks

Save two identical URLs in different positions, a changed page and a group with a borrowed tab. Check ordering after restart in Chrome and Firefox. Test a missing group capability, a full session, a concurrent revision change and a connection loss after the second tab opens. Verify that retrying the consumed plan opens zero additional tabs and that release preserves every original tab. Continue a three-page plan after two confirmed opens. Check that the third opens in a new tab. Copy the workspace to another profile and verify that the destination still has zero open task tabs until restore.
