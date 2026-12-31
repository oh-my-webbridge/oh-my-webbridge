---
name: oh-my-webbridge-design
description: Visual, typographic, surface, motion, and structural layout rules for oh-my-webbridge extension views, full-tab workspaces, page activity layer, brand icons, documentation site, and demo media.
version: 2026-12-31
---

# oh-my-webbridge design

## 1. Scope and priority

Applies to:

- The compact control panel (`360px` fixed width).
- Full-tab extension views: workspace shell, split triage inspector, flat hairline lists, and multi-step verification rails.
- The on-page activity layer rendered during active page control.
- Brand marks, toolbar state icons, documentation site, and demo media.

Does not apply to: terminal stdout/stderr formatting or machine-readable JSON payloads.

Conflict priority: facts and user requirements; accessibility and keyboard focus visibility; the reader's current decision; platform conventions (Chrome, Firefox, macOS, Windows); brand expression; decorative details.

## 2. Brand and readers

- [MUST] State comes first. Every view places connection and control state above secondary content, pairing an explicit text label with a status dot. Color never carries state alone.
- [SHOULD] Architectural minimalism inspired by Vercel Geist (light) and Linear Obsidian (dark). Establish visual depth through stepped surface luminance (`canvas` -> `rail` -> `surface` -> `well`) and full-bleed `1px` structural hairlines rather than drop shadows or stacked card boxes.
- [MUST] Zero static `box-shadow`. Static layout containers, extension popups, workspace rails, list sections, and command wells set `box-shadow: none`. Reserve shadows exclusively for transient floating overlays (dropdown menus, popovers, tooltips, command palettes) paired with a crisp `1px` border.
- [SHOULD] High-density desktop tool cadence. Default body text renders at `13px`, interactive controls at `28px–32px`, list rows at `min-h-10`, and panel horizontal rhythm at `12px–16px`.
- [SHOULD] `--omw-live` (`#ffb020`) appears only on active control states or time-bounded confirmation cues, never as decorative accent ink.
- [SHOULD] Plain, active, literal copy. One instruction per sentence, specific verb + object labels, zero marketing adjectives or exclamation marks.

## 3. Page structure and composition

### Compact control panel (`360px`)

- [MUST] Fixed `360px` width and `<= 560px` height. The browser extension window forms the outer boundary; internal regions run edge-to-edge (`0px` container radius) with zero outer margin cards.
- [SHOULD] Vertical band order separated by full-width `1px` hairlines (`border-b` / `border-t`): sticky header (`38px`: mark, title, connection state dot + label) -> urgent confirmation band (only while items await action, tinted `rgb(255 176 32 / 0.08)` with `2px` leading `--omw-live` stripe) -> primary target and control rows (`divide-y` with monospace uppercase band headers) -> collapsed single-row prompt disclosure trigger (`border-t`) -> anchored `32px` footer band (`--omw-rail` tint: pause toggle, diagnostic link, full-view link).
- [SHOULD] When disconnected or unverified, omit all routine management lists and render only the header, one diagnostic block (with single copyable command well when offline), and one primary button to open full-tab verification.
- [SHOULD] Keep idle text-entry fields collapsed to a single-row accordion trigger at the bottom of the panel so they never exceed one-third of resting height.

### Full-tab workspace shell (`>= 768px`)

- [SHOULD] Desktop views fill the viewport natively without fake window frames or floating padded card grids, using a **Vercel Architectural Grid + Split Triage** layout:
  - Full-bleed sticky top navigation (`44px`, `border-b`) pairing identity breadcrumb on the left with diagnostic/recovery actions on the right, above a flush full-bleed `variant="underline"` tab bar (`border-b`).
  - Centered `max-w-[820px]` architectural column framed by full-height `1px` `--omw-hairline` side rails (`border-x`) with `9px` corner hairline crosshairs at top-left and top-right intersections.
  - Page heading band (`border-b`) followed by a 3-cell horizontal `divide-x` telemetry bar (`--omw-rail` tint) uniting live connection status with its immediate pause/resume control inside the connection cell.
  - Time-bounded confirmation views embed a two-pane split triage inspector (`236px` master queue rail + `1fr` detail pane) inside the `820px` column, supporting `J`/`K` navigation, `Y`/`N` decision hotkeys, a 2-column property spec table, and a monospace payload block.
- [SHOULD] Below `768px`, multi-column telemetry grids and split triage rails stack vertically along `border-b` rules with `16px` horizontal padding.
- [SHOULD] Separate time-bounded confirmation queues from static preference lists into distinct top-level tabs.

### Edge-to-edge hairline list

- [MUST] No cards inside cards, and no floating rounded boxes wrapping routine preference groups. Groups open directly on the canvas with an uppercase-free `12px` medium section header band (`border-b` + `bg-rail/40` or clean `pt-5 pb-2` header with bottom rule), followed by flush `divide-y` rows aligned edge-to-edge across the column width.
- [SHOULD] Each row keeps `min-h-10` (`9px–11px` vertical padding): title and single-line consequence text on the left, interactive control or `tabular-nums` telemetry value on the right. Pointer-fine rows highlight cleanly via subtle surface luminance shift (`--omw-fill`), `0px` row radius.
- [SHOULD] Destructive resets sit in the final boundary-separated band behind `destructive-outline`.

### Multi-step verification rail

- [SHOULD] Steps stack inside one flush `divide-y` vertical track bounded above and below by `1px` `--omw-hairline` rules (or `border-y`), placing a `20px` circular index/check/spinner marker in the leading gutter (`--omw-success` when complete, `--omw-primary` when active).
- [SHOULD] Completed steps collapse to title and one-line verified outcome; upcoming steps show muted titles; only the active step expands (`height` + `opacity`).
- [SHOULD] Short verification codes (SAS) render in `28px` semibold `--omw-font-mono` with `tabular-nums`, spaced in two equal groups (`482 913`), paired with an inline countdown and origin binding label.
- [SHOULD] Ambiguous multi-candidate collisions display an inline full-width warning strip with a `2px` `--omw-danger` left bar and explicit per-candidate differentiation; disable default single-click approval while collision exists.

### Page activity layer

- [MUST] Non-interactive (`pointer-events: none`), hidden from assistive technology (`aria-hidden`), stripped before agent capture, and removed immediately when control ends.
- [SHOULD] Subtle `--omw-live` viewport perimeter glow (`180ms` in, `600ms` out, max pulse `0.5 Hz`), target outline with dark action chip, and corner live pill matching connection state.

## 4. Visual rules

### Typography

- [MUST] System UI and monospace font stacks only (`--omw-font-sans`, `--omw-font-mono`); no remote font fetches.
- [SHOULD] Roles (`size / line-height / weight / tracking`):
  - `Title-L`: `20px / 26px / 600 / -0.025em` (`0em` for `:lang(zh)`).
  - `Title`: `14px / 20px / 600 / -0.015em` (`0em` for `:lang(zh)`).
  - `Body`: `13px / 18px / 400 / 0`.
  - `Caption`: `12px / 16px / 500 / 0` (sentence case).
  - `Code`: `12px / 17px / 500` monospace (`tabular-nums`).
- [SHOULD] Enforce `font-variant-numeric: tabular-nums` on all counts, latencies, version tags, ports, and countdowns.

### Color and materials

- [MUST] Text contrast `>= 4.5:1`; interactive focus rings, icons, and active borders `>= 3:1`.
- [SHOULD] Palette tokens (`Decision`, target values for `packages/brand/theme.css`):
  - Light (Vercel Geist): `--omw-canvas: #ffffff`, `--omw-rail: #fafafa`, `--omw-surface: #ffffff`, `--omw-well: #f4f4f5`, `--omw-ink: #171717`, `--omw-ink-secondary: #666666`, `--omw-primary: #171717`, `--omw-primary-foreground: #ffffff`, `--omw-hairline: #eaeaea` (`rgb(0 0 0 / 0.08)`), `--omw-control: #d4d4d8`, `--omw-fill: rgb(0 0 0 / 0.035)`, `--omw-success: #16794f`, `--omw-danger: #cb2b2b`, `--omw-live: #ffb020`, `--omw-live-ink: #8a5300`.
  - Dark (Linear Obsidian): `--omw-canvas: #08080a`, `--omw-rail: #0d0d10`, `--omw-surface: #121216`, `--omw-well: #18181d`, `--omw-ink: #f4f4f5`, `--omw-ink-secondary: #8e8e98`, `--omw-accent: #5e6ad2` (optional Linear focus/selection highlight while keeping `--omw-primary: #f4f4f5` high-contrast action), `--omw-primary-foreground: #08080a`, `--omw-hairline: rgb(255 255 255 / 0.085)`, `--omw-control: rgb(255 255 255 / 0.16)`, `--omw-fill: rgb(255 255 255 / 0.04)`, `--omw-success: #3dd68c`, `--omw-danger: #ff6b6b`, `--omw-live: #ffb020`, `--omw-live-ink: #ffc453`.
- [SHOULD] Dark elevated surfaces and horizontal sticky headers apply a crisp top `inset 0 1px 0 rgb(255 255 255 / 0.04)` specular hairline instead of outer drop shadows.
- [SHOULD] Sticky toolbars over scrolling lists use `backdrop-filter: blur(16px) saturate(160%)` over `84%` surface tint, falling back to opaque `--omw-surface` under `@media (prefers-reduced-transparency: reduce)`.

### Radii, hairlines, icons, and motion

- [SHOULD] Radii hierarchy: `0px` for edge-to-edge layout bands, popups, workspace columns, and row dividers; `6px` (`--radius: 0.375rem`) for primary/outline buttons, text inputs, command wells, and floating popovers; `4px` for compact keycaps (`Kbd`) and tabular badges; `9999px` strictly for status dots, switches, and `20px` step markers.
- [MUST] Static shadows strictly forbidden (`box-shadow: none`). Floating popovers, select menus, and tooltips only use a `1px` `--omw-control` border plus tight subtle depth shadow (`0 4px 16px rgb(0 0 0 / 0.08)` light, `0 8px 24px rgb(0 0 0 / 0.45)` dark).
- [MUST] Icons from `lucide-react` (`14px–16px`, `strokeWidth={1.75}`); brand marks from `packages/brand/icons/`.
- [MUST] `2px` `focus-visible:ring-2` ring on all keyboard-focusable controls.
- [MUST] Tactile press (`active:scale-[0.97]`, `140ms cubic-bezier(0.23, 1, 0.32, 1)`); ban `transition: all`, `ease-in` entrances, and `scale(0)` starts.
- [SHOULD] Keyboard-triggered list moves (`J`/`K`, `/` focus, shortcut triggers) apply at `0ms` with no transition lag.
- [SHOULD] Floating popovers animate from `scale(0.96)` + `opacity: 0` around `var(--transform-origin)` (`160ms cubic-bezier(0.23, 1, 0.32, 1)`). Hover tints gate behind `@media (hover: hover) and (pointer: fine)`.
- [MUST] Under `prefers-reduced-motion: reduce`, swap spring height/scale transitions for `140ms` opacity cross-fades and halt pulsing.

## 5. Available primitives

Extension boundary: pages compose only the primitives below and `--omw-*` / `type-*` utilities; page code never edits `src/components/ui/*` internals.

| Role                      | Implementation                              | Source                                                                   | Usage condition                            | Status        |
| ------------------------- | ------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------ | ------------- |
| Surface & hairline tokens | `--omw-*` custom properties                 | `packages/brand/theme.css`                                               | All views (update to Geist/Obsidian steps) | To be updated |
| Motion & coss bindings    | `--ease-out`, `type-*`, `@theme`            | `extension/ui/src/styles.css`                                            | Extension styles                           | Partial       |
| Docs tokens               | Fumadocs tokens                             | `docs/app/tokens.css`                                                    | Documentation site                         | Implemented   |
| Actions & keycaps         | `Button`, `Kbd`                             | `extension/ui/src/components/ui/button.tsx`                              | Crisp `6px` actions and `4px` keycaps      | Partial       |
| Tabs & switchers          | `Tabs`, `SegmentedControl`                  | `extension/ui/src/components/ui/tabs.tsx`, `segmented-control.tsx`       | Flush underline tabs and compact toggles   | Implemented   |
| Inputs & controls         | `Switch`, `Input`, `Textarea`, `OTPField`   | `extension/ui/src/components/ui/*`                                       | Preferences, instant filter, manual code   | Implemented   |
| Disclosures & feedback    | `Collapsible`, `ToastProvider`, `Spinner`   | `extension/ui/src/components/ui/*`                                       | Collapsible technical rows, live status    | Implemented   |
| Workspace shells          | `WorkspaceShell` (`rail`/`grid`/`split`)    | `extension/ui/src/components/rail-page.tsx`                              | Full-tab layout container                  | To be updated |
| Verification rail         | `Steps`, `Step`, `SasDisplay`               | `extension/ui/src/components/steps.tsx`                                  | Multi-step setup and code verification     | Partial       |
| Rows & wells              | `HairlineRow`, `CommandWell`, `StatusLabel` | `extension/ui/src/components/*`                                          | Flush `1px` list rows, CLI wells, state    | Partial       |
| Confirmation rows         | `ReviewSheet`, `ReviewBar`                  | `extension/ui/src/components/review-sheet.tsx`                           | Time-bounded queue items                   | Implemented   |
| Brand & locale            | `BrandMark`, `LanguageMenu`                 | `packages/brand/icons/`, `extension/ui/src/components/language-menu.tsx` | Header mark and locale selector            | Implemented   |

## 6. Copy and number formats

- [SHOULD] Headings use sentence case with no trailing period; action buttons use verb + object (`Approve edit`, `Copy command`).
- [SHOULD] Secondary descriptions state concrete side effects or permission scope in one line, never repeating the control label.
- [MUST] Mask secret tokens to first 4 and last 4 characters (`9a4e…c108`).
- [SHOULD] Chinese UI leaves one space between CJK text and ASCII/numbers, keeps identifiers in Latin script, and uses plain declarative phrasing.

## 7. Anti-patterns

- [MUST] Any `box-shadow` on static containers, cards, popups, panels, or decorative frame wrappers.
- [MUST] Cards inside cards, or wrapping routine lists in padded rounded boxes (`rounded-lg border p-4`) inside another container.
- [SHOULD] Pill badges for versions, row counts, protocol IDs, or ordinary metadata.
- [SHOULD] Centered hero blocks with symmetric feature card grids or decorative icon tiles.
- [SHOULD] `transition: all`, `ease-in` entrances, `scale(0)` starts, or sluggish delays on keyboard shortcuts.
- [SHOULD] Mixing transient confirmation alerts directly above static settings inside one scrollable box.

## 8. Implementation and integration

- Style entrypoint: `extension/ui/src/styles.css` loads Tailwind v4, `@oh-my-webbridge/brand/theme.css`, and defines `--ease-out` / `--ease-in-out` plus hairline/luminance surface utilities.
- Theme switching: `.dark` on `html` synchronized with `prefers-color-scheme` and optional explicit override.
- Primitives: keep `extension/ui/src/components/ui/*` unmodified; attach `active:scale-[0.97]` and zero-shadow hairline rules through wrapper classes and `styles.css`.

## Glossary

| Concept                        | Name                  |
| ------------------------------ | --------------------- |
| Compact toolbar view           | compact control panel |
| Full-tab workspace shell       | workspace shell       |
| Flush borderless list band     | hairline list         |
| Command block with copy action | command well          |
| On-page agent indicators       | activity layer        |
| Amber signal token             | live                  |
| Keyboard shortcut chip         | kbd                   |
