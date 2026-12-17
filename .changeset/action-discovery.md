---
"oh-my-webbridge": minor
---

# Check which browser actions are available

`omw capabilities --browser firefox wait` checks whether you can run an expression before opening a tab. Selector waits work without the `userScripts` grant. The daemon reports `unknown` for older extensions. ([#128](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128))
