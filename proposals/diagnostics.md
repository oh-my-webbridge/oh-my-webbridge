# Compare page diagnostics across viewports and browsers

Design proposal · page observations and local comparison

A checkout button is visible on a desktop layout but disappears on a narrow screen. A useful report identifies the element, its clipping ancestor, the viewport actually measured and any missing evidence. A blank area in a screenshot alone cannot tell the reader why the button disappeared.

## Inspect one element

```json
{
  "session": "layout",
  "action": "diagnose",
  "args": {
    "selector": "main button[type=submit]",
    "checks": ["layout", "styles", "accessibility"],
    "properties": ["display", "visibility", "overflow"]
  }
}
```

Resolve one element in the selected frame of a [held tab](../docs/content/docs/sessions.mdx). Capture the document identity before and after sampling. A different document or detached element invalidates the result. Reading the current layout must preserve focus, scroll position and form values. Reject ambiguous selectors. A manual observation may read a borrowed tab in place. Viewport changes, coverage collection and repeated navigation require owned tabs. Invalidate an observation if the selected frame changes or the page is discarded during measurement.

```json
{
  "viewport": { "width": 390, "height": 844, "scale": 1 },
  "layout": { "state": "observed", "visibleFraction": 0, "clippedBy": ["section"] },
  "styles": {
    "state": "observed",
    "display": "block",
    "visibility": "visible",
    "overflow": "visible"
  },
  "accessibility": { "state": "observed", "source": "dom", "hasName": true }
}
```

Measure viewport intersection and ancestor clipping separately from sampled hit targets. Label coordinates in CSS pixels relative to the selected frame. Include transforms and scroll offsets when translating to a parent. Report `frame_boundary` when that translation cannot be measured. Keep inaccessible checks distinct from a completed check with zero findings.

## Checks and evidence

| Check             | Evidence                                                                                                                           | Limits on interpretation                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Layout and styles | Bounding rectangles, clipping ancestors, overflow and sampled occlusion. Allowlist computed properties.                            | A point sample can miss an overlay. Do not emit arbitrary CSS values containing URLs.     |
| Accessibility     | Role, presence of a name, label association, heading order and image alternative text. Identify the source as DOM or browser tree. | Report individual findings. A passing sample cannot certify a page.                       |
| Fonts             | Declared family and loading status. Report rendered fonts only with direct browser evidence.                                       | A CSS list alone cannot identify the rendered face.                                       |
| Performance       | Navigation timing, resource counts and transfer sizes for a named observation window.                                              | Preserve missing values, cache effects, timing restrictions and measurement time.         |
| Coverage          | Observed script and style usage during an explicitly started interval on an owned tab.                                             | End collection on stop, detach or release. An unvisited route can still need those bytes. |
| Site metadata     | Declared manifest link, structured data types, visible service worker state and advertised sitemap links.                          | Fetching additional documents requires a separate request.                                |

Use the existing [Chrome actions](../extension/src/actions.ts) and [Firefox actions](../extension/src/firefox/actions.ts) as entry points. Share validation and result types. Report support per check and browser. Preserve existing console and network recordings. If a measurement would replace an active recording, return a conflict before starting.

## Compare two captures

1. Begin with manual capture on the current viewport. For a matrix, require an approved URL and a fresh owned tab for each viewport. Limit a run to four browser and viewport combinations in total, one at a time. Reserve each test tab against concurrent [tab controls](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/133) until cleanup. Check support for viewport changes and required observations before opening any page.
2. Use the [profile routing rules](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128) for a browser pair. Give each browser its own session. Record the final URL, page marker, selector, locale, readiness result, actual viewport, scale, revision when available and sample time. If the marker is missing or the two pages show different records, mark them incomparable. Keep the observations and explain the mismatch.
3. Obtain approval for screenshots separately. The [current screenshot action](../docs/content/docs/reference/actions.mdx) writes a file. If a region must stay private, require a capture path that masks it before any file is written. Skip the screenshot if the path or mask location is unavailable. A comparison mask can ignore a moving clock in an already approved image. It cannot protect the original file. Store approved images in a private local directory with a user-selected expiry.
4. Compare pixels only for the same page state, locale, viewport, image dimensions and scale. Require matching mask regions and record the excluded area. A fully masked image has no comparable pixels. At different viewport sizes show the layout measurements side by side. Keep missing samples in the report. Stop before saving a file that would exceed the 32 MiB budget for all artifacts in this run.
5. Release or close only tabs created by this run. If a capture or cleanup is uncertain, record the affected tab and stop before opening another. Report partial results even when cleanup fails. Stop coverage and restore any temporary viewport settings before releasing a tab.

## Separate box visibility from hit testing

A container with `content-visibility: hidden` can still paint its own background. [Blink](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/dom/element.cc#L13882-L13899) checks content visibility on ancestors while testing opacity on the element and its ancestors. [Gecko](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/base/Element.cpp#L828-L865) checks for a box, hidden ancestors and optional opacity and visibility conditions. Use the box result for geometry. Require visible contents as well when a marker supplies text for a comparison.

For each point, [Blink](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/dom/tree_scope.cc#L239-L265) tests the frame viewport and the layout tree, then [retargets the hit](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/dom/tree_scope.cc#L289-L305) for the document. [Gecko](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/base/DocumentOrShadowRoot.cpp#L527-L535) uses the layout viewport and [returns the first hit](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/base/DocumentOrShadowRoot.cpp#L550-L565). A transparent overlay with pointer events enabled can take all three hits while the button has a visible fraction of one. An overlay with `pointer-events: none` lets the hit reach the element underneath.

## Measure a scaled clipping box

A page scales a coupon and its container by different amounts on each axis. The container clips half the coupon’s width and half its height. The visible fraction should stay at one quarter after scaling.

[Blink](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/dom/element.cc#L3551-L3562) forms the bounding rectangle from the element’s quads and reports [layout width](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/dom/element.cc#L2504-L2512) separately. [Gecko](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/base/Element.cpp#L1196-L1206) asks the frame for a [rectangle that accounts for transforms](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/layout/generic/nsIFrame.cpp#L8833-L8837). The [client dimensions](https://drafts.csswg.org/cssom-view/#dom-element-clientwidth) use the unscaled layout.

A responsive page can switch from `transform: scale(.5, .75)` to `scale: .5 .75`. The [individual transform properties](https://drafts.csswg.org/css-transforms-2/#individual-transforms) are independent of `transform`. [Blink](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/style/computed_style.h#L2137-L2144) and [Gecko](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/layout/style/nsStyleStruct.h#L1909-L1920) check them separately. Report `transformed` when the target or an ancestor uses `transform`, `translate`, `rotate` or `scale`.

For each clipping ancestor, divide its rendered border box width by its layout width. Use that ratio to place both horizontal edges of the client area in the frame viewport. Compute the vertical ratio separately. This handles positive, axis-aligned scaling, including a scale applied farther up the tree. Rotations and skew still use bounding rectangles. Check `samples` to see which elements receive the hits.

## Implementation checks

Ship layout, computed properties and label checks first. Use a fixture with a clipped button, a transparent overlay, a missing label, a delayed font and a nested frame. Compare wide and narrow layouts in both browsers. Repeat a fixed viewport with a masked clock and then move the button. Confirm that the clock does not trigger a difference and the moved button does. Detach the frame mid-sample, deny a capture and interrupt a coverage interval. Verify that the report explains each gap and leaves the original session's recordings intact. Compare two equal-sized pages that show different order numbers. Expect no pixel comparison. Request a privacy mask on a capture path that only writes original files. Verify that the run saves no image.
