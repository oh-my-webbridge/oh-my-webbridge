# Discover actions and choose a paired profile

Design proposal · CLI, SDK, daemon and extension

A script wants to read a page in Firefox. Before opening a tab it needs to know which profile will handle the request, whether that extension understands the action and whether the user needs to grant access. Trying a write to find out can change the page.

## Start with the connected browser

[Routing today](../docs/content/docs/architecture.mdx#multi-browser-routing) allows one live connection per browser. [Session bindings](../internal/bridge/bindings.go) store a browser name. Keep that model for the first release of discovery. Add an authenticated, read-only daemon query outside the session queue. A query must leave session counts, bindings, active tabs and permission prompts unchanged.

```sh
omw capabilities --browser firefox
omw capabilities --browser firefox evaluate
```

The first form lists action names with short states. The second asks for one contract. An illustrative response for the second call follows.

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

| State              | Caller decision                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `available`        | Dispatch with normal tab, argument and permission checks.                                                                                                                       |
| `needs_permission` | Show the browser setting. Only a user gesture can start a [permission request](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/permissions/request). |
| `disabled`         | The user has turned off the OMW feature for this profile.                                                                                                                       |
| `unsupported`      | The extension explicitly reports that the action or subcommand is unavailable.                                                                                                  |
| `unknown`          | The peer predates discovery or lacks enough information to answer.                                                                                                              |

An offline browser produces `browser_offline`. A schema describes syntax. The worker still checks the selected document, frame and live permission at dispatch. Invalidate cached details on disconnect, permission changes and extension replacement. Keep private page data out of discovery.

## Add profile routing separately

A second release can distinguish independently paired installations of the same browser. Give each pairing a daemon-local opaque ID and a user-selected alias. Only expose aliases through authenticated local commands. Keep profile directories, account names and key material private.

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

## Verification for implementation

- Compare reported arguments with accepted and rejected requests on both workers. Cover an old worker, an unknown action, a denied grant and revocation between discovery and dispatch.
- Pair two Chrome profiles and Firefox. Restart the daemon with only the second Chrome profile connected. The first profile's session must remain offline. Reconnect, rename an alias and check the original tab set.
- Reuse a session name after a successful close. Check that stale results, cursors and queued events from its previous binding cannot enter the new session.
- Compare two browsers with separate, explicitly selected sessions on the same public fixture. Report each profile's capabilities and observations independently.
