# Repair bookmarks after moving local files

Design proposal for the extension and local daemon

A reader moves a collection of manuals into an archive. The bookmarks still point to the old directory. Two editions share the filename `guide.pdf`. The reader needs to see why a particular file might be the right one before changing the bookmark.

## Select the files to check

The user picks a bookmark folder in the extension and grants access to a local directory through a trusted host file picker. If the old and new locations are in different directories, ask the user to select each one. The same directory may serve both roles. The picker returns a short-lived directory ID to the task. Only the local review screen displays absolute paths.

```json
{
  "session": "manuals",
  "action": "local_bookmarks",
  "args": {
    "cmd": "inspect",
    "folderId": "b4",
    "sourceDirectoryId": "r1",
    "searchDirectoryId": "r2"
  }
}
```

The worker selects local file bookmarks in the folder under the profile's bookmark read grant. Send local addresses only to the paired daemon. Return an inspection ID, opaque bookmark and candidate IDs, match reasons and coverage to the caller. The daemon checks the original path only if it falls inside the source directory. Distinguish missing files from denied access, unavailable volumes and paths outside the grant. If a drive is offline, the reader can reconnect it before choosing a replacement. A matching filename elsewhere cannot establish that the original is gone.

Keep the directory grant local to this profile and session. Expire it after ten minutes, on cancellation or when the session ends. Recheck the grant before returning results and again before applying a change. Keep filenames, absolute paths and file contents out of logs.

## Check the bookmark folder

Two folders named Library can contain different editions. Display the path and folder ID in Settings. As in [bookmark sync](https://github.com/oh-my-webbridge/oh-my-webbridge/blob/docs/propose-bookmarks/proposals/bookmarks.md#check-the-selected-folder), read the ancestors and direct entries. Review up to 2,000 direct entries. The path and entries together must fit in 2 MiB. If the folder contains more than 100 direct file links, ask the reader to choose a smaller folder. Bookmarks in other branches stay outside those limits.

Compare the path, IDs, positions and direct entries again before handing paths to the daemon and before writing a replacement. If a check fails, close the review. Moving the selected folder under a different parent with the same title fails this check. Moving it back after the check still requires a new review. Appending a link to an unrelated folder leaves the review valid.

## Show why a candidate matched

The daemon can consult a move record the user selects or look for files inside the approved archive. Use the operating system's file URL handling. Check resolved paths against the selected roots. Skip links to other directories, network shares, special files and unreadable entries. Inspect at most 2,000 bookmark nodes and 5,000 directory entries per inspection and return up to five candidates per bookmark. Count skipped and inaccessible entries separately. Report an incomplete scan and let the user narrow the directory.

| Evidence                                                     | Review screen                                                                                        |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| A selected move record maps the old path to an existing file | Show the recorded move and verify that the destination still exists.                                 |
| A saved digest matches a candidate                           | Label the content match only if the user authorized reading the candidate and a prior digest exists. |
| Only names, sizes or dates match                             | Display the candidates together. Leave the selection empty.                                          |

Do not open a document to infer its subject. A move record can be stale. Show the path and evidence at the time of approval, including a choice to leave the link unchanged. A digest check requires a separate choice for a specific file in the review screen. Show its size before reading. Stop when the grant expires or the file changes. Keep digest values local and discard them when the inspection ends.

## Confirm a replacement

```json
{
  "session": "manuals",
  "action": "local_bookmarks",
  "args": { "cmd": "preview", "inspectionId": "i2", "bookmarkId": "b7", "candidateId": "c3" }
}
```

Bind the selection to one inspection, its session generation and both directory grants. Reject a candidate from another inspection even if its filename matches. Require the user to select the file in the local review screen. Build the new file URL from the chosen file and preserve the original fragment. Show the old and new locations, including any page fragment, and explain that browser sync may copy the local address to another device. Give the user the option to copy the new address locally if the browser cannot edit this kind of bookmark.

Reuse the approval and recovery steps in the [bookmark proposal](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/130). This action needs specific permission to replace a local file URL. An ordinary web bookmark edit accepts HTTP(S) addresses only. Use the same profile reservation as folder sync. Invalidate any outstanding sync or restore preview covering the changed bookmark. Keep file addresses out of cross-browser copies. A [migration report](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/138) may flag a local link for review but cannot confer directory access.

Immediately before writing, check that the original volume is still available and the old file is still missing within an approved directory. Recheck the bookmark ID and URL, the selected file's identity and its location within the grant. Stop if a check fails or the source state is unknown. Replace only the approved address. Read back the title, folder, position and URL. A lost reply requires inspection of that bookmark before another attempt. Report address verification separately from opening the document.

## Decode a file path once

[Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/net/base/filename_util.cc#L104-L129) rejects escaped slashes and NUL bytes before unescaping the file path. [Firefox on Unix](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/netwerk/base/nsURLHelperUnix.cpp#L51-L79) builds the path from URL components, unescapes it and checks for an embedded NUL. A bookmark repair must point to the same path in both browsers.

Check the escaped and decoded path in [Go’s URL representation](https://pkg.go.dev/net/url#URL.EscapedPath). If decoding creates a separator, mark the record `unsupported`. For example, `one%2Ftwo.pdf` cannot identify a single filename. The URL segment `one%252Ftwo.pdf` names a file containing the literal characters `%2F`. Keep the fragment separate from the path check. A fragment such as `#page=7&part=one%2Ftwo` survives the replacement.

## Acceptance cases

Use two editions with the same basename and a filename containing spaces and non-Latin characters. Recover a link ending in `#page=7` and check that the page reference survives. Unmount the source volume, revoke directory access and move the candidate after review in separate runs. Each case should leave the original link intact. Compare the browser's ability to update a file URL in disposable Chrome and Firefox profiles. Inspect a second folder in the same session and try the first folder's candidate in that preview. Revoke the source grant while the search grant remains active. Both attempts must leave the bookmark unchanged.
