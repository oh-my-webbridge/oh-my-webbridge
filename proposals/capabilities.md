# Discover actions and choose a paired profile

Design proposal · CLI, SDK, daemon and extension

A script wants to read a page in Firefox. Before opening a tab it needs to know which profile will handle the request, whether that extension understands the action and whether the user needs to grant access. Trying a write to find out can change the page.

## Start with the connected browser

Use the authenticated daemon query before choosing a task name. It runs outside the session queue. A query must leave session counts, bindings, active tabs and permission prompts unchanged.

```sh
omw capabilities --browser firefox
omw capabilities --browser firefox evaluate
```

The first form lists action names with short states. The second asks which arguments and permissions one action needs. An illustrative response for the second call follows.

```json
{
  "browser": "firefox",
  "action": "evaluate",
  "revision": 1,
  "state": "needs_permission",
  "permissions": ["userScripts"],
  "scope": "held_tab",
  "batch": true,
  "args": {
    "type": "object",
    "required": ["code"],
    "properties": { "code": { "type": "string" } }
  }
}
```

Use the extension's action registry for argument schemas, supported subcommands, batch rules and permission checks. Share examples with the [protocol validators](../extension/src/protocol.ts). The SDK returns the same JSON. Keep the list under 64 KiB and each detail under 32 KiB. Return a size error for an oversized contract instead of cutting JSON.

Describe each subcommand separately. A profile can allow bookmark reads while edits are disabled. Report whether a command reads profile data, needs a held or owned tab, or coordinates two profiles. An operation that starts a job, consumes approval or coordinates profiles requires a separate call. Reject it anywhere in a batch before the first step runs.

| State              | Caller decision                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `available`        | Dispatch with normal tab, argument and permission checks.                                                                                                                       |
| `needs_permission` | Show the browser setting. Only a user gesture can start a [permission request](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/permissions/request). |
| `disabled`         | The user has turned off the OMW feature for this profile.                                                                                                                       |
| `unsupported`      | The extension explicitly reports that the action or subcommand is unavailable.                                                                                                  |
| `unknown`          | The peer predates discovery or lacks enough information to answer.                                                                                                              |

An offline browser produces `browser_offline`. A schema describes syntax. The worker still checks the selected document, frame and live permission at dispatch. Invalidate cached details on disconnect, permission changes and extension replacement. Keep private page data out of discovery.

## Permission checks in the browser

[Chromium 159.0.8154.6](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/extensions/browser/api/permissions/permissions_api.cc#L153-L168) checks the extension's active permissions. [Firefox 160.0.1](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/extensions/parent/ext-permissions.js#L227-L242) checks named permissions and allowed origins separately. Use `permissions.contains` for discovery. An interactive request belongs in Settings.

In Firefox, [selector waits](../extension/src/firefox/actions.ts) run through the extension's page helper. Expression waits and `evaluate` [both call `userScripts.execute`](../extension/src/firefox/inject.ts). Check `argumentPermissions.expression` for the optional `userScripts` grant. Selector waits remain available when the grant is missing.

## Route by pairing

[Routing](../docs/content/docs/architecture.mdx#multi-browser-routing) distinguishes independently paired installations of the same browser. Each pairing has a daemon-local ID and an alias. [Session bindings](../internal/bridge/bindings.go) store the ID. Only authenticated local commands expose aliases.

```sh
omw profiles list
omw capabilities --profile research bookmarks
omw call --profile research reading list_tabs
```

1. Bind the alias to the verified pairing. Reject duplicate aliases and duplicate live connections for a single pairing. Keep one queue per session and retain the existing global admission limits.
2. Store the pairing ID with the browser in a versioned binding. Renaming the alias leaves the binding intact. A request naming a different pairing fails with `session_profile`.
3. For an unbound name, keep today's browser choice. If that browser has multiple eligible profiles, require an explicit selection with `ambiguous_profile`. A disconnected bound profile stays offline even when another connects.
4. On migration, resolve an old browser-only record only when exactly one enrolled pairing matches and confirms that session. Otherwise hold it for explicit resolution. Write the upgraded file atomically. Require a separate config directory for downgrade while profile bindings exist.
5. Route native browser connections separately. Keep an ambiguous Chrome target list unavailable until the client selects a profile. Treat Firefox containers as an optional choice for a new tab within one profile. Reject an unavailable container before navigation.

## Keep a session distinct from its name

Give each new binding an opaque generation. Carry it in commands and reconnect messages. The daemon and worker must agree on the pairing, name and generation before resuming a task. A peer that only reports names can run existing commands. Report `unknown` when a peer cannot describe its support. Require explicit support from both peers before running commands that depend on a generation.

Bind search cursors, inbox items and edit approvals to that generation. A successful close retires it. Reject stale references even if a user opens a new task under the same name. On disconnect, suspend delivery until the peers reconcile. Keep saved workspaces and schedules under the pairing so they can outlive the task that created them. Starting another task requires a fresh check of the profile grant.

## Coordinate two profiles

For operations such as [folder sync](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/130) and [migration checks](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/138), the caller's session belongs to the first profile. Use both stored IDs for a saved pair. For a new pair, resolve both aliases before starting. Require distinct pairings and reject a source that conflicts with the caller's binding. Allocate a temporary task in the second profile under the ordinary session limits. Pin both IDs for the operation. Every request to a worker still names just one session.

The daemon sends each step through the corresponding task's queue. Never hold one queue while waiting to enter the other or waiting for a user decision. Reject concurrent plans for the same pair as busy, including requests in reverse order. Release the temporary task on completion, refusal, timeout or cancellation. Any unresolved write stays in its recovery record. A later inspection requires a fresh task and fresh grant checks. On an uncertain close, reconcile that task before reusing its capacity.

## Verification for implementation

- Compare reported arguments with accepted and rejected requests on both workers. Cover an old worker, an unknown action, a denied grant and revocation between discovery and dispatch.
- Pair two Chrome profiles and Firefox. Restart the daemon with only the second Chrome profile connected. The first profile's session must remain offline. Reconnect, rename an alias and check the original tab set.
- Reuse a session name after a successful close. Check that stale results, cursors and queued events from its previous binding cannot enter the new session.
- Compare two browsers with separate, explicitly selected sessions on the same public fixture. Report each profile's capabilities and observations independently.
- Start a comparison from each side at once. Check that only one starts. Rename an alias, disconnect the second profile and assign its former alias elsewhere. The comparison must stay with the original pair.
