---
"oh-my-webbridge": minor
---

# Keep a task with its browser profile

A task stays with the same profile across restarts and renames. If only another profile reconnects, the task stays offline. Pick a profile by name or ID with `--profile`.

The daemon now writes version 2 of `bindings.json`. To assign an older session to a connected profile that reported it, run `omw profiles bind ID SESSION`. Run older daemons with a separate `OMW_HOME`. ([#128](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128))
