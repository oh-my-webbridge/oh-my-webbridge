---
"oh-my-webbridge": patch
---

# Let benchmark tools finish writing before cleanup

The benchmark runner waits for its child processes to exit before removing their profiles. A relay writing its final state could previously cause a completed run to fail with `ENOTEMPTY`. ([#161](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/161))
