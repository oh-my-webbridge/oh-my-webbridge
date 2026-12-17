---
"oh-my-webbridge": minor
---

# Keep table headers across pages of results

When `extract` splits a table into pages, each page includes the column headers and any cells that still span its rows. A label from one row group stops at the next group, even when the HTML sets `rowspan="0"`. ([#134](https://github.com/oh-my-webbridge/oh-my-webbridge/pull/134))
