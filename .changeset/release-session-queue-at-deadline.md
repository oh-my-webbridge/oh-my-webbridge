---
"oh-my-webbridge": patch
---

# Release a session's queue when a stuck command reaches its deadline

In Chrome, a command whose browser call never settles, such as `evaluate` on a page that called `window.print()`, held its session until the tab closed, so every later command in that session, `list_tabs` included, timed out with `outcome_unknown`. The next command now starts once the stuck one's deadline or cancellation has passed; the stuck command keeps its slot until the browser ends it, and order between commands within their deadlines is unchanged. ([#142](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/142))
