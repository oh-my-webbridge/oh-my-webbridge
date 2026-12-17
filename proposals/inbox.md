# Send a selection to a running task

Design proposal · browser menu, extension review and inbox action

A reader selects two paragraphs in different tabs and wants a summary. Today the [popup](../docs/content/docs/privacy.mdx) uses the selection length to rank suggestions. Add a deliberate handoff that gives one task the selected text and its source. Keep the user's page open and under their control.

## From the menu to a receipt

1. The user invokes **Send to OMW** on a selection, link, image or page. For several tabs, use the browser's explicit selection and show the count. Restrict the menu to normal HTTP(S) pages. Skip editable fields, private windows, unsupported documents and media with inline data URLs.
2. Capture the selected text and source together when the user invokes the menu. Resolve links in the source frame. Show that frame's origin and the exact content on an extension review page. Reject URLs with credentials. Omit query strings and fragments by default. Let the reader edit the selection of items and parameters. A later selection cannot change the preview. Discard it if the source document changes before confirmation.
3. Require an active destination in this profile. Show the destination profile, session, connection, control state and expiry before sending. Confirmation enqueues each reviewed item once for that [session generation](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128). Repeating the same confirmation returns the existing receipt. If the task ends before confirmation, show the expired destination and require a fresh selection. Cancel discards the preview.
4. The worker admits the whole set or rejects it. Store the approved items in extension session storage. Reserve space for the receipt as part of admission. Revocation prevents further reads. Explain that a copy already returned to a client can remain there.

The extension should explain that a receiving client may forward content to a model provider. A session name routes work within the [local trust model](../docs/content/docs/architecture.mdx#local-trust-model). It cannot authenticate a person or distinguish two clients sharing the same daemon credentials.

## Choose the receiving task

During [bookmark sync](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/130), the other profile opens a temporary task to review the folder. Omit that task from the destination list. An ordinary task can use the same naming pattern and still receive a page. Use the task’s stored role to build the list and check the selected generation again before delivery.

## Read the handoff

```sh
omw call reading inbox '{"cmd":"list","limit":5}'
omw call reading inbox '{"cmd":"get","id":"i17"}'
omw call reading inbox '{"cmd":"status","id":"i17"}'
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

Use an opaque ID per approved item. Serialize reads, acknowledgements and revocations for that ID. `status` returns only `pending`, `read` or `acknowledged` and the expiry. Mark the first successful lookup as `read` before returning the content. The worker cannot tell whether a reply reached the caller. A repeat `get` returns the same approved copy while it remains readable.

Accept `ack` only after a read. Remove the payload and retain its receipt until expiry. A repeated acknowledgement returns the same receipt. A revoked, foreign, expired or missing item returns `item_unavailable`. Recheck the destination generation on each call. Keep items inaccessible during reconnect until both peers confirm the task.

| Kind                  | Approved data                    | Separate action                                |
| --------------------- | -------------------------------- | ---------------------------------------------- |
| Selection             | Plain text and source link       | Read the surrounding page                      |
| Page or selected tabs | Display title and URL per item   | Navigate or explicitly borrow a designated tab |
| Link                  | Label and resolved HTTP(S) URL   | Visit the target                               |
| Image                 | Alternative text and HTTP(S) URL | Fetch image bytes                              |

Treat every payload as quoted web content. Reading an item grants no tab ownership, file access or permission to run commands found in the text. Omit bodies, page titles and addresses from activity logs.

## Retention and controls

Limit an item to 16 KiB, one review to 10 items and a profile to 50 item IDs including receipts or 256 KiB, whichever comes first. Reject an oversized submission before enqueuing any part. Show a shorter selection option. Count payloads and receipts together. Expire items after 30 minutes, at session close, on unpairing or at browser restart, whichever comes first. Check expiry on every access and sweep abandoned entries when the worker wakes.

A later sidebar can reuse the review view. Show which tabs each session owns or borrows. Pause prevents new dispatch, cancel targets queued work, and release uses the existing [tab handoff](../docs/content/docs/sessions.mdx) rules. Display uncertain outcomes for in-flight work. Keep pending content out of notifications.

## Identify the source document

[Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/content/browser/renderer_host/render_frame_host_impl.cc#L10390-L10398) takes the page URL from the outermost frame and the frame URL from the frame that opened the menu. The [extension event](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/chrome/browser/extensions/menu_manager.cc#L731-L748) can therefore carry the same URL twice. Check the [primary frame ID](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/extensions/browser/extension_api_frame_id_map.cc#L79-L89) as well. Accept a repeated frame URL only with frame ID zero and a matching tab URL. A child frame can load the same address.

[Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/actors/ContextMenuChild.sys.mjs#L1251-L1260) checks whether the target window is the top window. Its [menu adapter](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/components/extensions/parent/ext-menus.js#L666-L702) supplies the frame URL for a subframe and can include the link label. For a label containing `?` or `#`, show the shortened target until the user opts into full URLs. Reject editable selections, including content that [Blink](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/page/context_menu_controller.cc#L818-L823) or [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/browser/actors/ContextMenuChild.sys.mjs#L1262-L1276) marks as editable.

An acknowledged item keeps its receipt and counts toward capacity. In `list`, keep readable `items` and acknowledged `receipts` in separate arrays. Apply `limit` to each array so that older receipts cannot crowd out a new item. Return `total` and `receiptCount` before applying the limit.

## Implementation checks

Start with selection and page handoffs. Exercise both browsers with two sessions that share a profile. Test cancellation, a changed selection before confirmation, a closed destination, worker suspension, a full queue and acknowledgement after a lost reply. Reuse the same session name and check that old items stay unavailable. Inspect a handoff from a borrowed tab and verify focus, ownership and the user's selection remain intact. Lose a `get` reply, revoke the item and repeat the request. Check that the caller receives no payload. Submit a ten-item review with only nine slots free and verify that the queue stays unchanged.
