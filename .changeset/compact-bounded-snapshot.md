---
"oh-my-webbridge": minor
---

# Return a compact, bounded `snapshot` by default

A `snapshot` without options now returns the compact tree and stops at 24000 characters, so its JSON result fits in one agent tool result (Claude Code shows up to 30,000 characters inline). The result lists `truncated` before `tree`, so a caller that cuts long output still sees it. Pass `"compact": false` and `"maxChars": 192000` for the previous output. `find` still searches the full tree. ([#117](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/117))
