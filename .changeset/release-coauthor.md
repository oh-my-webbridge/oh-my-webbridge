---
"oh-my-webbridge": patch
---

# Include maintainer co-authorship on prepared release commits

Adds a `Co-authored-by` trailer via `OMW_COAUTHOR` when `prepare release` builds `release/next` commits, preserving single-line subject matching for automated tagging.
