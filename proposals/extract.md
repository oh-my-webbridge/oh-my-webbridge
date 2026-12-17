# Extract structured records from a held page

Design proposal · Chrome and Firefox page readers

A reader needs the headings, source links and tables from a long report. A [snapshot](../docs/content/docs/reference/actions.mdx) helps locate the report, while [read_page](../extension/src/page-read.ts) gives text in chunks. A structured reader should preserve the relationship between a section, its links and its cells.

## One type per request

```json
{
  "session": "research",
  "action": "extract",
  "args": { "type": "links", "selector": "article", "external": true, "limit": 20 }
}
```

```json
{
  "type": "links",
  "document": "d7",
  "items": [
    {
      "ordinal": 3,
      "text": "Field data",
      "href": "https://example.org/field",
      "heading": "Methods"
    }
  ],
  "complete": true,
  "nextCursor": null,
  "warnings": []
}
```

Resolve the current held tab and selected frame using the [session rules](../docs/content/docs/sessions.mdx). An optional selector must identify one root. An absent root is an error. Keep traversal inside that root and frame. Preserve document order and duplicates. Read the current document once without navigating, clicking, fetching linked resources or executing embedded code. Capture the tab, frame and document identity before and after collection. Discard the projection if any changed or the root detached. A selected paragraph received through the [inbox](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/131) is a copy. To read a live selection, the session must still hold the source tab and resolve the frame independently.

## Record types

| Type                                   | Fields and interpretation                                                                                                                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outline`                              | Heading text, level, document ordinal and existing fragment ID. Preserve skipped levels.                                                                                                     |
| `links`, `images`                      | Labels or alternative text and resolved HTTP(S) addresses. Resolve against the document base. Compare origins with the document for `external`. Include image dimensions only when observed. |
| `tables`                               | Caption, row groups and cells with header role, row span and column span. Preserve blank cells and separate nested tables.                                                                   |
| `code_blocks`, `selection`             | Preserve whitespace. Label a language only when the page declares it. Require the selection to lie wholly inside the root and outside editable fields.                                       |
| `metadata`, `feeds`, `structured_data` | Return declared titles, canonical links, social tags, feed links and bounded JSON-LD with source labels. Report invalid blocks individually.                                                 |
| `article`, `citation`                  | Return ordered blocks or bibliographic fields with evidence for author, title, date, DOI and URL. Preserve missing values and conflicting dates.                                             |

Start with headings, links and tables. Use one typed record model and fixture set across the Chrome reader and [Firefox page code](../extension/src/firefox/page.ts). Validate type-specific options, including during batch preflight. Reject `external` on tables. Mark a restricted frame unavailable instead of reading the top document. Reject HTTP(S) links with embedded credentials. Treat JSON-LD as local data. Do not resolve remote contexts or fetch a canonical link while collecting records.

## Keep table spans inside a row group

Two consecutive `tbody` elements can list different regions. A cell naming the first region can span every row in its own group. Carry that label onto the next page only while the reader is still in the same group. The [HTML table model](https://html.spec.whatwg.org/multipage/tables.html#table-model) keeps a cell within one row group.

[Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/html/html_table_row_element.cc#L73-L84) and [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/html/HTMLTableRowElement.cpp#L79-L90) compute the index within a section from its rows. A `template` between two rows does not count. [Blink](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/layout/table/table_layout_utils.cc#L211-L217) caps a span at the number of rows left in the section. [Gecko](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/layout/tables/nsCellMap.cpp#L296-L306) locates the cell map and [counts the covered rows](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/layout/tables/nsCellMap.cpp#L1881-L1900) within it.

Keep the declared `cell.rowSpan` and use `spans[].until` for the first row outside the span. A zero value covers the rest of the group. If the group contains rows 1 and 2, a span of 0 or 8 starting at row 1 ends before row 3. Keep the column headers when moving to another group.

## Limits and consistency

- Default to 20 records, maximum 100. Stop collection at 5,000 inspected nodes or 256 KiB of projected records. Report a scan limit even if a page of rows is full.
- Return at most 64 KiB of UTF-8 JSON per response, including the envelope and cursor. Split tables between rows. Count each row toward the limit. Repeat the table ID, column headers and original row indices. Preserve the origin of a cell spanning a page break. If even one row with its headers cannot fit, stop with `complete: false`, `nextCursor: null` and `row_too_large`. Identify the table and row so the reader can narrow the selection.
- Page through a frozen projection for up to 60 seconds, one per session. Bind its opaque cursor to the session instance, tab, frame, document and options. Expire on navigation, frame change, replacement, release or [discard](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/133). A mutated page needs a new extraction to see new data.
- `complete` means the scan finished and the last page has been read. A null cursor with `complete: false` must include a reason. Keep page text out of logs and clear cached rows on session close.

## Read the next page

For a result with `nextCursor: "c8"`, continue in the original session with `{"action":"extract","session":"research","args":{"cursor":"c8"}}`. The cursor already identifies the projection, offset and original options. Reject extra options. Repeating a valid cursor returns the same page. Each non-null next cursor must advance past at least one record. Starting another extraction replaces the projection and returns `stale_cursor` for the old one.

A [scheduled observation](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/135) uses its own task and fresh document. A cached page or a partial scan cannot stand in for that observation.

## Export and follow-up work

Render Markdown and BibTeX from the same records in the client using maintained serializers. Preserve code fences and escape titles and links. Label page-supplied text as untrusted. Require an explicit destination for a local archive and store the original address, capture time and a manifest of missing resources. Keep asset downloads separately authorized. A PDF reader needs its own supported input, page range, file size cap and provenance. Distinguish image-only pages from empty extracted text.

## Resolve links in the selected document

An anchor can have no `href`, an empty `href` or a relative address. [Blink’s anchor implementation](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/html/html_anchor_element.cc#L341-L344) calls [Document::CompleteURL](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/dom/document.cc#L7786-L7802) with the document base. [Gecko’s anchor code](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/html/nsGenericHTMLElement.cpp#L684-L693) passes the attribute to [Element::GetURIAttr](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/base/Element.cpp#L4485-L4512), which checks for its presence and resolves it against the base URI. Skip a missing attribute. Resolve an empty one against the same base used for a relative path.

A frame may set a base on another origin. Resolve the target first, then compare it with the frame’s origin for `external`. A link can therefore be external even when it contains only a fragment. Match link relation tokens without regard to ASCII case, as [Blink](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/html/link_rel_attribute.cc#L45-L51) and [Gecko](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/base/LinkStyle.cpp#L159-L188) do when they process `alternate`. Keep the original feed media type in the result.

## Implementation checks

Run a shared report fixture on both browsers with relative links, an external base URL, repeated headings, non-Latin text, merged cells, a nested table and invalid JSON-LD. Compare record order and page boundaries. Change a frame during paging, release the tab and repeat a cursor from another session. Assert a clear expiry result and zero requests to linked resources. Compare a citation with missing authors against the original metadata. Split a spanning cell across two pages. Repeat the second cursor and compare row indices. Make one row exceed the response limit using many small cells and verify a terminal warning.
