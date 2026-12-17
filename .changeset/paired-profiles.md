---
"oh-my-webbridge": minor
---

# Choose a paired browser profile

Run `omw profiles list` and `omw profiles rename ID research`, then select it with `omw call --profile research reading list_tabs`. A session follows the pairing across renames and reconnects. Closing it retires its generation. ([#128](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/128))

Paired profiles use version 2 of `bindings.json`. For an unresolved browser-only session, run `omw profiles bind ID SESSION` with a connected profile that reported the session. Use a separate `OMW_HOME` for older daemons.
