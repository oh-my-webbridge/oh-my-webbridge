---
"oh-my-webbridge": minor
---

# Review bookmark changes in the extension

List folders with `omw call library bookmarks '{"cmd":"roots"}'`. Enable editing separately to preview a change. Check the affected entries in the extension settings before applying it. The worker checks the current folder order and saves recovery data before the first edit. ([#130](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/130))

Use `sync_preview` with `parentId`, `peerProfile` and `peerFolderId` to compare links in two folders. Approve each list in its own profile, then pass the preview ID to `sync_apply`. A later preview can use the returned `pairId`.
