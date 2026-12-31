---
"oh-my-webbridge": patch
---

# Keep an approved pairing through a brief disconnect

If the daemon cannot save an approved pairing, the setup page keeps **Retry saving** available when the same session reconnects, even if the connection drops during a retry. A new session needs a separate request and approval. ([#161](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/161))
