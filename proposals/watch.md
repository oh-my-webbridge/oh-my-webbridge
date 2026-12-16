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

The first release supports visible text from one element in the main document. Restrict setup to a held, normal HTTP(S) page with the same final URL. Preview the matched text, frequency, destination profile, expiry and local storage cost. Tell the user that future visits will contact this site with that profile's current login. Require approval in the extension before `add` stores a schedule.

Use a local daemon timer while the daemon is running. Set a minimum interval of 15 minutes, up to 10 active watches per profile and one running check per profile. Default expiry is seven days. Require review for renewal or a different target. A missed interval produces one due check on resume, even after a long sleep.

## Run one check

1. Resolve the original pairing and live grant. When either is unavailable, record `offline` or `needs_permission` and leave the baseline intact. Never switch to another browser or profile.
2. Open a dedicated background task tab in an isolated task session with the user's approved preset. Use the ordinary [navigation and cleanup rules](../docs/content/docs/sessions.mdx). A scheduled visit can still have effects on a site. Exclude form submissions, scripted interactions and automatic sign-in.
3. Require the expected final address, readiness marker and exactly one matching, nonempty element. Treat a redirect, missing marker or unexpected document as `needs_review`. Pause on that state. A login form at the same address can evade a weak marker, so preview a page-specific marker during setup.
4. Normalize line endings and trim outer whitespace. Preserve order and internal spaces. If the observation exceeds 32 KiB, report `too_large`. Compare only complete successful samples. The first sample establishes the baseline and sends no alert.
5. Commit a changed sample and its event together using the watch ID and monotonically increasing revision. Close only the tab created for this check. Report a cleanup failure and suspend further visits until the tab is reconciled.

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Active: first valid sample
    Active --> Active: equal or changed sample
    Active --> Delayed: offline or timeout
    Delayed --> Active: next valid sample
    Delayed --> Paused: three consecutive failures
    Pending --> Paused: review required
    Active --> Paused: pause or review required
    Paused --> Pending: approve new baseline
    Paused --> Active: resume existing baseline
    Active --> Expired: expiry
```

A missed deadline after opening a tab can leave its outcome uncertain. Record the run ID before dispatch and inspect owned tabs on recovery. Suppress another run until the previous one has a known disposition. Cancellation invalidates that run's right to publish a sample. Expiry and removal apply in every state.

## Read changes and stop visits

- `list` shows the last success, last attempt, next due time, state and reason. `history` lists revisions. `diff` returns a bounded line diff for two retained versions and flags truncation. Preserve each failed attempt separately from successful samples.
- Keep up to 10 samples and 20 attempt summaries per watch in private local files. Omit contents from routine logs. `pause` stops scheduling. `remove` also drops the saved data and pending events. Purge on expiry and unpairing.
- Start with local pull-based events. A user can enable a generic browser notification per watch. Include the watch name only after explicit selection. Deduplicate by watch ID and revision. A failed notification leaves the event readable.
- Later, offer a bounded event queue for opted-in bookmark changes and completed downloads. Deliver source-specific IDs with sequence numbers and a gap flag on overflow. Check the current source grant again before returning any details.

## Implementation checks

Drive a fixture with a ticking clock outside the selected list. Append one row, repeat it, return an empty list, redirect to a sign-in page and exceed the size limit. Check for exactly one change event. Sleep through several intervals, restart the worker during capture and remove a watch during a delayed response. Verify no catch-up burst, stale publication or modification of a user's own tabs.
