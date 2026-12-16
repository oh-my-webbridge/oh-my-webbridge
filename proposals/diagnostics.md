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

Resolve one element in the selected frame of a [held tab](../docs/content/docs/sessions.mdx). Capture the document identity before and after sampling. A different document or detached element invalidates the result. Reading the current layout must preserve focus, scroll position and form values.

```json
{
  "viewport": { "width": 390, "height": 844, "scale": 1 },
  "layout": { "state": "observed", "visibleFraction": 0, "clippedBy": "section" },
  "styles": {
    "state": "observed",
    "display": "block",
    "visibility": "visible",
    "overflow": "visible"
  },
  "accessibility": { "state": "unavailable", "reason": "tree_not_exposed" }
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

1. Begin with manual capture on the current viewport. For a matrix, require an approved URL and a fresh owned tab for each viewport. Limit a run to four captures, one at a time. Check support for viewport changes and required observations before opening any page.
2. Use the same page marker, selector, locale and readiness rule. Record actual viewport, scale, browser, page revision when available and observation time. Give each browser its own explicit session. Mark differing conditions in the result.
3. Capture screenshots through the [separate capture action](../docs/content/docs/reference/actions.mdx) with user approval. Record masks for sensitive and dynamic regions. Use a private local artifact directory and a user-selected retention period. Cap a run at 32 MiB.
4. Compare captures only at matching dimensions and scale. Report changed regions with the mask and comparison settings. For differing viewports compare layout measurements side by side. Keep missing samples in the report.
5. Release or close only tabs created by this run. If a capture or cleanup is uncertain, record the affected tab and stop before opening another.

## Implementation checks

Ship layout, computed properties and label checks first. Use a fixture with a clipped button, a transparent overlay, a missing label, a delayed font and a nested frame. Compare wide and narrow layouts in both browsers. Repeat a fixed viewport with a masked clock and then move the button. Confirm that the clock does not trigger a difference and the moved button does. Detach the frame mid-sample, deny a capture and interrupt a coverage interval. Verify that the report explains each gap and leaves the original session's recordings intact.
