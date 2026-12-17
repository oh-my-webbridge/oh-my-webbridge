---
"oh-my-webbridge": minor
---

# Read headings, links and table rows from the selected frame

Use `omw call research extract '{"type":"links","selector":"article","limit":20}'` to read links with their section headings. Request the next page with just the returned cursor. The current result stays fixed for up to a minute. Table rows carry their headers and cells that span a page break. ([#134](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/134))
