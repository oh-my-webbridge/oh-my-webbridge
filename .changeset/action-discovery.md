---
"oh-my-webbridge": minor
---

# Check browser actions before opening a session

Run `omw capabilities --browser firefox evaluate` to check whether Firefox needs the user scripts permission. Omit the action to list the selected browser's operations. The daemon reports `unknown` for older extensions. ([#128](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128))
