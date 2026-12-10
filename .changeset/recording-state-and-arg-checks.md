---
"oh-my-webbridge": minor
---

# Report whether `console` and `network` are recording, and reject arguments that actions ignored

`console` and `network` lists now include `recording`, so an empty list without a recording no longer looks like a quiet page. `console` rejects an unknown `cmd`, and `clear` without a recording no longer starts one. A recording stops when a `cdp` call sends `Runtime.disable` (root session, console) or `Network.disable` (network) to its session, and a network recording in a cross-process frame stops when that frame goes away. A stopped recording keeps the entries it captured until `stop`, `console` `clear` or the next `start`, and `network` `detail` then fails with `request_missing`.

Actions now fail with `invalid_args` instead of skipping an argument they cannot use: an unknown `frame` `cmd`, or a `frame` call that names no frame; `emulate` without fields, with `deviceScaleFactor` or `mobile` but no `width` and `height`, with a negative `deviceScaleFactor`, with only one of `latitude` and `longitude` or either out of range, or with an invalid `colorScheme`, `offline` or `data`; `storage` with an unknown `kind`, without `name` for `get`, `set` and `remove`, or without a string `value` for `set`; `cookies` `set` in Chrome without a cookie name or with mistyped fields; `mouse` `move`, `down` and `up` without `x` and `y`, or any `mouse` call with an `amount` outside -100000 to 100000; an unknown `button` or `scroll` `direction` in Chrome; `get` `attr` without `attribute`; and `wait` with an unknown `load` or `state`. `batch` checks these arguments before its first step runs. ([#119](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/119))
