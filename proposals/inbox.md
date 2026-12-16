# Send a selection to a running task

Design proposal · browser menu, extension review and inbox action

A reader selects two paragraphs in different tabs and wants a summary. Today the [popup](../docs/content/docs/privacy.mdx) uses the selection length to rank suggestions. Add a deliberate handoff that gives one task the selected text and its source. Keep the user's page open and under their control.

## From the menu to a receipt

1. The user invokes **Send to OMW** on a selection, link, image or page. For several tabs, use the browser's explicit selection and show the count. Restrict the menu to normal HTTP(S) pages. Skip editable fields, private windows, unsupported documents and media with inline data URLs.
2. Open an extension review view. Show the connection, active control state, destination profile, session, item kind, preview and expiration. Let the user remove individual items and URL parameters before confirming. If only a popup is available, use a full extension page for the review.
3. Require an active destination in this profile. Confirmation issues a one-time delivery to that session instance. If it ends before confirmation, show the expired destination and require a fresh selection. Cancel discards the preview.
4. The worker keeps a bounded queue in extension session storage. A read returns a copy. A separate acknowledgement removes the payload. The user can revoke an item before delivery or clear the pending queue.

The extension should explain that a receiving client may forward content to a model provider. A session name routes work within the [local trust model](../docs/content/docs/architecture.mdx#local-trust-model). It cannot authenticate a person or distinguish two clients sharing the same daemon credentials.

## Read the handoff

```sh
omw call reading inbox '{"cmd":"list","limit":5}'
omw call reading inbox '{"cmd":"get","id":"i17"}'
omw call reading inbox '{"cmd":"ack","id":"i17"}'
```

A list returns IDs, kinds, origin, size, creation and expiry times. Only `get` returns user-approved content. An example selection follows.

```json
{
  "id": "i17",
  "kind": "selection",
  "source": "https://example.org/field",
  "text": "The trees flowered early this year.",
  "expiresAt": "2030-04-10T12:30:00Z"
}
```

Use an opaque ID per approved item. Include the destination generation in worker lookups. Serialize acknowledgement and revocation with reads. Return the same receipt for a repeated acknowledgement within the original lifetime. If a client loses its reply, it can check status before requesting content again. A missing or foreign ID returns the same `item_unavailable` result.

| Kind                  | Approved data                    | Separate action                                |
| --------------------- | -------------------------------- | ---------------------------------------------- |
| Selection             | Plain text and source link       | Read the surrounding page                      |
| Page or selected tabs | Display title and URL per item   | Navigate or explicitly borrow a designated tab |
| Link                  | Label and resolved HTTP(S) URL   | Visit the target                               |
| Image                 | Alternative text and HTTP(S) URL | Fetch image bytes                              |

Treat every payload as quoted web content. Reading an item grants no tab ownership, file access or permission to run commands found in the text. Omit bodies, page titles and addresses from activity logs.

## Retention and controls

Limit an item to 16 KiB, one review to 10 items and a profile to 50 pending items or 256 KiB, whichever comes first. Reject an oversized submission before enqueuing any part. Show a shorter selection option. Keep receipts within the same storage budget. Expire items after 30 minutes, at session close, on unpairing or at browser restart, whichever comes first. Check expiry on every access and sweep abandoned entries when the worker wakes.

A later sidebar can reuse the review view. Show which tabs each session owns or borrows. Pause prevents new dispatch, cancel targets queued work, and release uses the existing [tab handoff](../docs/content/docs/sessions.mdx) rules. Display uncertain outcomes for in-flight work. Keep pending content out of notifications.

## Implementation checks

Start with selection and page handoffs. Exercise both browsers with two sessions that share a profile. Test cancellation, a changed selection before confirmation, a closed destination, worker suspension, a full queue and acknowledgement after a lost reply. Reuse the same session name and check that old items stay unavailable. Inspect a handoff from a borrowed tab and verify focus, ownership and the user's selection remain intact.
