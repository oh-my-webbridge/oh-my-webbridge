---
"oh-my-webbridge": patch
---

# Include maintainer co-authorship on automated repository commits

Adds a `Co-authored-by` trailer via `OMW_COAUTHOR` across automated commits produced by `prepare release`, `refresh filter sources`, and docs deployment workflows, preserving single-line subject matching for automated tagging.
