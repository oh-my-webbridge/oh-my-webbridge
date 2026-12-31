---
"oh-my-webbridge": patch
---

# Host release metadata on GitHub Pages

Publish `latest.json`, `index.json`, and per-version `SHA256SUMS` files on GitHub Pages so `install.sh`, `install.ps1`, the browser extensions, and `omw update` resolve releases without querying `api.github.com` or `raw.githubusercontent.com`. Separate the Pages workflow into independent fast-deploy lanes for install scripts, release metadata, media assets, and documentation builds. ([#155](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/155))
