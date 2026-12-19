---
"oh-my-webbridge": minor
---

# Update the daemon manually

<!-- breaking -->

The v0.6.2 daemon skips automatic installation of v0.7.0. Finish active tasks, run `omw update` and update each browser extension. If a package manager installed OMW, use it for the upgrade.

If an older task reports `session_profile`, reconnect its original profile. Run `omw profiles list`, then `omw profiles bind ID SESSION` with the ID of the connected profile that reported the task and the task name.

**Downgrading** requires a separate `OMW_HOME`. As soon as v0.7.0 saves a paired profile, it writes version 2 of `bindings.json`. A v0.6.2 daemon ignores that file and can overwrite it. ([#128](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128))
