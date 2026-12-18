---
"oh-my-webbridge": patch
---

# Document the upload switch reload, evaluate scope and idle limits

The action reference and skill now note that changing Chrome's "Allow access to file URLs" switch reloads the extension and releases every session's tabs, that top-level declarations in `evaluate` stay in the page's global scope between calls, and that `wait {"idle":true}` never settles while a request stays open, such as a long poll. ([#140](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/140))
