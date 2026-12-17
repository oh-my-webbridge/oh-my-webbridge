# Watch a specific part of a page for changes

Design proposal · local daemon scheduler and browser observation

A reader checks a notice board every morning. Its clock updates on every visit. The useful event is a change to the list of notices. [wait](../docs/content/docs/reference/actions.mdx) handles a condition within one command. This proposal schedules separate observations that can span browser restarts.

## Define the observation

```json
{
  "session": "notices",
  "action": "watch",
  "args": {
    "cmd": "preview",
    "url": "https://example.org/notices",
    "selector": "main .notices",
    "ready": "main h1",
    "intervalMinutes": 60,
    "retention": 5
  }
}
```

The first release supports visible text from one element in the main document. Restrict setup to a held, normal HTTP(S) page with the same final URL. Preview the matched text, frequency, destination profile, expiry and local storage cost. Tell the user that future visits will contact this site with that profile's current login. Require approval in the extension before `add` stores a schedule. Confirm the exact URL, selector, readiness marker, preset and expiry together. Store a pairing-scoped schedule, independent of the setup session. The preview is an example. The first successful scheduled visit supplies the comparison baseline.

Use a local daemon timer while the daemon is running. Set a minimum interval of 15 minutes, up to 10 saved watches per profile and one running check per profile. Default expiry is seven days. Require review for renewal or a different target. A missed interval produces one due check on resume, even after a long sleep. Count paused watches toward that limit. Require an integer `retention` of 1–10 samples, default five. The current baseline counts toward that limit. With only one sample, a caller can see that a revision changed but cannot request a diff against an evicted version.

## Run one check

1. Resolve the original pairing and live grant. When either is unavailable, record `offline` or `needs_permission` and leave the baseline intact. Never switch to another browser or profile.
2. Open a dedicated background task tab in an isolated task session with the user's approved preset. Use the ordinary [navigation and cleanup rules](../docs/content/docs/sessions.mdx). A scheduled visit can still have effects on a site. Exclude form submissions, scripted interactions and automatic sign-in. Reserve the owned tab against [tab controls](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/133) for the duration of the run. Count the task against normal session limits. Record a capacity failure without touching other sessions.
3. Require the expected final address, readiness marker and exactly one matching, nonempty element. Treat a redirect, missing marker or unexpected document as `needs_review`. Pause on that state. A login form at the same address can evade a weak marker, so preview a page-specific marker during setup.
4. Normalize line endings and trim outer whitespace. Preserve order and internal spaces. If the observation exceeds 32 KiB, report `too_large`. Compare only complete successful samples. The first sample establishes the baseline and sends no alert.
5. Recheck the schedule revision, live grant, expiry and run ID in the same step that publishes the result. If any check fails, discard the observation. Save a changed sample and its event together. Use a monotonically increasing revision per watch, including after a new baseline. Reset the failure count on every valid sample. An unchanged sample keeps its revision.

On every exit, including a redirect, cancellation or oversized result, close only the task created for this run. If cleanup is uncertain, block further visits until the task is reconciled. Reconciliation can finish after deletion using only the task and run IDs. It cannot publish a sample.

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Active: first valid sample
    Pending --> Delayed: temporary failure
    Pending --> Paused: pause or review required
    Active --> Active: equal or changed sample
    Active --> Delayed: temporary failure
    Delayed --> Active: next valid sample
    Delayed --> Delayed: second temporary failure
    Delayed --> Paused: third failure, pause or review required

    Active --> Paused: pause or review required
    Paused --> Pending: approve new baseline
    Paused --> Active: resume existing baseline
    Pending --> Expired: expiry
    Active --> Expired: expiry
    Delayed --> Expired: expiry
    Paused --> Expired: expiry
```

Offline, busy and timeout count as temporary failures. A retry before the first success still establishes a baseline without an alert. Pause immediately on lost permission, unexpected content, `too_large` or uncertain cleanup. Resume only with a current grant and known cleanup outcome. Resuming resets the failure count. Keep the last valid baseline when the target is unchanged. A changed target requires a new baseline. A watch with no prior sample resumes in Pending.

A missed deadline after opening a tab can leave its outcome uncertain. Record the run ID before dispatch and inspect owned tabs on recovery. Suppress another run until the previous one has a known disposition. Pausing, removing or renewing a watch invalidates that run's right to publish a sample. Expiry and removal apply in every state.

## Read changes and stop visits

- `list` shows the last success, last attempt, next due time, state and reason. `history` lists revisions. `diff` returns a bounded line diff for two retained versions and flags truncation. Preserve each failed attempt separately from successful samples.
- Keep up to 10 samples and 20 attempt summaries per watch in private local files. Omit contents from routine logs. `pause` stops scheduling. `remove` also drops the saved data and pending events. Purge on expiry and unpairing.
- Start with local pull-based events. A user can enable a generic browser notification per watch. Include the watch name only after explicit selection. Deduplicate by watch ID and revision. A failed notification leaves the event readable. Keep at most 20 pending events per watch. Return the revision and a gap flag after overflow. Reading events leaves them pending until the caller acknowledges a revision. Mark evicted samples unavailable even when the event is retained.
- Later, offer a bounded event queue for opted-in bookmark changes and completed downloads. Deliver source-specific IDs with sequence numbers and a gap flag on overflow. Check the current source grant again before returning any details.

## Check visibility and finish a pending visit

An element can have a box inside a fully transparent container. With the opacity check enabled, [Blink](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/dom/element.cc#L13876-L13901) walks the element and its ancestors. [Gecko](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/base/Element.cpp#L836-L863) checks whether the frame belongs to a zero-opacity subtree. Apply these checks to both selectors. Also reject a target whose own `content-visibility` hides its text. The box can still be present.

[Chromium](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/content/browser/service_worker/service_worker_version.cc#L653-L669) checks pending work and keepalive state before accepting an idle worker’s request to stop. [Firefox](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/toolkit/components/extensions/parent/ext-backgroundPage.js#L1127-L1139) can suspend the extension background page after its idle timer expires. Store the run ID and cleanup task before opening a tab. After a restart, finish pending cleanup before scheduling another visit. A paused or removed watch drops its run ID, so a late response cannot advance the baseline.

## Keep drafts out of saved notices

A notice board can add a reply editor inside the list after the reader approves a schedule. [Blink](https://github.com/chromium/chromium/blob/98a2592026af8d673b9fa83b626ac68bdf4ae78a/third_party/blink/renderer/core/editing/element_inner_text.cc#L204-L210) collects text from child nodes. For a rendered element, [Gecko](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/html/nsGenericHTMLElement.cpp#L3328-L3332) also [walks the descendants](https://github.com/mozilla-firefox/firefox/blob/58fed86b1b6864ad71b83c910a879d6f1a6b678b/dom/base/Range.cpp#L3433-L3452). The list itself can be read-only while a reply inside it is editable.

Check the target at preview and on each visit, before reading `innerText`. If the target is editable or contains an editor or form field, return `needs_review`. Ignore inputs of type `hidden`. Pause the schedule and keep the last successful revision. Choose a narrower selector for the notices before approving another schedule.

## Implementation checks

Drive a fixture with a ticking clock outside the selected list. Append one row, repeat it, return an empty list, redirect to a sign-in page and exceed the size limit. Check for exactly one change event. Sleep through several intervals, restart the worker during capture and remove a watch during a delayed response. Verify no catch-up burst, stale publication or modification of a user's own tabs.
