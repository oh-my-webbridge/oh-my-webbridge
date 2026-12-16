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

A saved record could look like this.

```json
{
  "version": 1,
  "id": "w4",
  "revision": 2,
  "name": "Orchards",
  "groups": [
    {
      "title": "Field notes",
      "pages": [
        { "url": "https://example.org/field", "title": "Field notes" },
        { "url": "https://example.org/maps", "title": "Maps" }
      ]
    }
  ]
}
```

Store snapshots in profile-local extension storage. Use the workspace ID for access. Replacing a named workspace needs the expected revision and explicit confirmation. Limit each snapshot to 32 pages and 64 KiB, each profile to 20 snapshots. Show storage use and a delete control. Clear records on unpairing. List metadata only until the user selects a record.

## Restore into a fresh session

```sh
omw call monday workspace '{"cmd":"plan","id":"w4","revision":2}'
omw call monday workspace '{"cmd":"restore","planId":"r8"}'
omw call monday workspace '{"cmd":"status","planId":"r8"}'
```

1. Validate the entire record, browser capabilities, ownership, destination and [32-tab limit](../docs/content/docs/sessions.mdx). Require an empty session. Return the ordered destinations and groups. Call out exact duplicates and unsupported grouping. Preserve duplicates unless the user removes one.
2. Require approval of the displayed plan in the destination profile. Bind it to that session instance and revision for two minutes. Opening links can contact external sites. Recheck the plan and capacity before dispatch.
3. Open one owned background tab at a time through the existing navigation path. Begin with a single group. Support several groups only when the worker can track membership across release, worker restart and close. A user may choose a flattened plan before dispatch.
4. Record the result per ordinal. Distinguish tab creation from page readiness. On failure stop with the created tab IDs, uncertain ordinal if any and remaining entries. A lost acknowledgement requires inspection of the receipt and live session. Never repeat a whole restore automatically.

Keep the receipt until session close. If the worker loses it during a restart, report `outcome_unknown` for a previously dispatched plan. Use [release_tabs](../extension/src/release-tabs.ts) to keep or close confirmed owned tabs. Closing the restored session leaves the saved workspace available.

## Windows and transfer

Add move, regroup, collapse and reorder operations for owned tabs after restore works. Explicitly select the destination task window and preserve focus. A cross-browser transfer previews a copy of approved links in a second paired profile. Resolve destination groups afresh. Keep source tabs and browser-specific identifiers local.

Treat a recently closed session as a separate, optional source of link suggestions. Offer a user-selected workspace at startup through an extension prompt. Changing browser startup preferences requires a separate product decision.

## Implementation checks

Save two identical URLs in different positions, a changed page and a group with a borrowed tab. Check ordering after restart in Chrome and Firefox. Test a missing group capability, a full session, a concurrent revision change and a connection loss after the second tab opens. Verify that retrying the consumed plan opens zero additional tabs and that release preserves every original tab.
