---
"oh-my-webbridge": patch
---

# Retry an approved pairing after a save error

If the daemon cannot save a pairing, choose **Retry saving** to use the approved request before it expires. Pausing or pairing again cancels pending commands when the connection settings change. A browser action already in progress can still finish.

Settings counts a local bookmark repair only when it needs your input. Skill updates keep older installations that other clients still use and report a damaged `skills.json` without overwriting it. ([#160](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/160))
