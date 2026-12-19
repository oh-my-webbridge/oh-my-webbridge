# Describe the result

Add one Markdown fragment for each user-visible change. Versioning and release notes come from these files, not commit messages.

```markdown
---
"oh-my-webbridge": patch
---

# Reconnect immediately after pairing

Changing the token while startup is reading settings starts a fresh connection, without waiting for the periodic alarm. ([#2](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/2))
```

Use `patch` for fixes, `minor` for capabilities and `major` for breaking releases. A pre-1.0 minor that requires a manual update includes `<!-- breaking -->` on its own line between paragraphs. Describe who needs to act and how to migrate. The daemon waits for a manual update on major releases and on releases with this marker.

For a security fix, add `<!-- security -->` between paragraphs. The notes list it under Security fixes, and the CLI warns users until the daemon runs that release. Describe the result, link the PR once it exists and state any scope limits.

Write the body in GitHub Flavored Markdown. Release notes place fragments one after another, so close every block a fragment opens and limit raw HTML to `<!-- comments -->`; HTML meant as text belongs in inline code or a code block. Link reference definitions and footnote labels apply to the whole notes, so write links inline as `[text](url)` and put notes in the text. `pnpm run release:check` reports other HTML, an unclosed block, a definition or a footnote with the fragment's file and line.

`pnpm run release:plan` previews the version. `pnpm run release:version` consumes fragments, synchronizes package/lock/daemon/extension versions and renders the changelog and release notes. Do not edit generated release sections by hand.
