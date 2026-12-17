---
"oh-my-webbridge": minor
---

# Save a task workspace and reopen it later

Enable workspaces in Settings. Use `omw call research workspace '{"cmd":"preview","name":"Notes","tabIds":[12,15]}'` to review task tabs, then call `save` with the preview ID. In an empty task, use `plan` with the saved ID and revision. Approve the destinations in Settings and call `restore` with the plan ID. Use `status` to check which tabs opened. ([#132](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/132))
