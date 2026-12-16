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
- Let callers filter by inactivity when a timestamp exists. An idle tab can still be uploading a file or holding a draft.
- Keep personal tab lookup in a separately authorized search. A search match cannot serve as a tab control request.

## Preview and apply controls

```sh
omw call reading tabs '{"cmd":"preview","operation":"discard","tabIds":[14,18]}'
omw call reading tabs '{"cmd":"apply","previewId":"p3"}'
```

The extension displays a decision for each ID. Check the foreground tab of every window, pinned or audible state, active recording, dialogs, ongoing task commands and detectable edits or capture. Exclude known hazards. Skip a candidate when a required check is unavailable. Explain that even a page passing these checks may have unsaved application state. Require the user to approve the exact list in the extension.

Revalidate document identity, ownership and eligibility immediately before each operation. Consume approval once. For [discard](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/discard), read back the tab state and invalidate frame and element handles on success. A later activation can reload the page. Report each ID as confirmed, skipped, failed or uncertain. Stop after an uncertain dispatch. Show the live state before proposing another operation.

Ship mute and unmute first, with an explicit target value. Add discard after both browsers pass the checks. Treat pinning as a layout change. If it would break task grouping, reject it before moving the tab. Use a new preview to reverse a confirmed mute or pin.

## Keep profile tools separate

The following extensions to this design each need a separate setting, a capability result and a review of browser support. Granting tab controls leaves all three off.

| Tool       | First release                                                                                                                                                                                | Later work                                                                                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Downloads  | List up to 25 records with basename, progress, state and timestamp. Hide local paths. Distinguish the existing [download action](../docs/content/docs/reference/actions.mdx) from inventory. | Pause or resume a selected transfer after checking its current state. Require confirmation before cancellation. Keep file deletion outside the action.                             |
| Site data  | Report origin, storage category, measurement scope and whether a size is an estimate. Cover only the selected origin of a held page.                                                         | Preview clearing an explicit category for one origin. If the browser can only clear a wider scope, reject the operation. Explain sign-out and local data loss before confirmation. |
| Extensions | Show the user a local inventory with name, version, enabled state and declared permissions where supported.                                                                                  | Let the user select entries for a private export or compare two exports. Omit internal identifiers and update URLs by default. Keep enablement and removal in browser settings.    |

Cap inventory replies at 64 KiB. Bind pagination to a profile and the current grant. Omit filenames, extension lists and site details from logs. Provide a local clear control for cached observations. Separate browser-wide observations from metrics measured on an individual page.

## Implementation checks

Use disposable profiles with a playing tab, an editor, an already discarded page and a borrowed tab. Change focus between preview and approval, navigate one candidate and revoke the grant. Check each exclusion reason. Simulate a browser refusing discard and a lost response after a mute. Verify actual state before reporting success. For inventory, test unknown sizes, two same-name downloads and an origin that would require a wider deletion.
