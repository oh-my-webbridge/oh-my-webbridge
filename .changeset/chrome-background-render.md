---
"oh-my-webbridge": patch
---

# Let background views render during Chrome waits

When waiting for text, a selector or an idle page, Chrome can run pending animation frames in a background task tab. The tab stays in the background. Borrowed tabs keep their existing focus state. ([#124](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/124))
