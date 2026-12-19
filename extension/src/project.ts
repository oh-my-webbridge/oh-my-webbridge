import type { Args, Json, JsonObject } from "./protocol.js";

export type Projection = {
  stamp: string;
  items: JsonObject[];
  warnings: JsonObject[];
  error?: string;
};

// Chrome serializes this function into the selected context. Firefox calls it
// in the isolated page script. Keep its dependencies inside the function.
export function project(options: Pick<Args, "type" | "selector" | "external">): Projection {
  const stamp = JSON.stringify([location.href, performance.timeOrigin]);
  const items: JsonObject[] = [];
  const warnings: JsonObject[] = [];
  const result = { stamp, items, warnings };
  if (!options.type) return result;
  let root: Element = document.documentElement;
  if (options.selector) {
    let matches: NodeListOf<Element>;
    try {
      matches = document.querySelectorAll(options.selector);
    } catch {
      return { ...result, error: "invalid_selector" };
    }
    if (matches.length !== 1)
      return { ...result, error: matches.length ? "ambiguous_selector" : "element_missing" };
    root = matches[0]!;
  }
  const encoder = new TextEncoder();
  let size = 0;
  let nodes = 0;
  let heading = "";
  let limited = false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const tables = new Map<
    HTMLTableElement,
    { id: number; headers: JsonObject[]; spans: JsonObject[]; section: Element | null }
  >();
  const address = (value: string | null) => {
    if (value === null || value.length > 8192 || !URL.canParse(value, document.baseURI)) return;
    const url = new URL(value, document.baseURI);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.password && !url.username)
      return url;
  };
  const append = (fields: JsonObject) => {
    const row = { ordinal: items.length, ...fields };
    const cost = encoder.encode(JSON.stringify(row)).length + 1;
    if (cost > 63999) {
      warnings.push({
        code: fields.tableId === undefined ? "record_too_large" : "row_too_large",
        tableId: fields.tableId ?? null,
        row: fields.row ?? items.length,
      });
      limited = true;
    } else if (size + cost > 262144) {
      limited = true;
      warnings.push({ code: "projection_limit" });
    } else {
      items.push(row);
      size += cost;
    }
  };
  const label = (e: Element) => (e.textContent ?? "").trim();
  const relation = (link: HTMLLinkElement, name: string) =>
    Array.from(link.relList).some((token) => token.toLowerCase() === name);
  if (options.type === "selection") {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed)
      return { ...result, error: "selection_missing" };
    const range = selection.getRangeAt(0);
    const excluded = "input,textarea,select,[contenteditable]";
    if (
      !root.contains(range.commonAncestorContainer) ||
      root.closest(excluded) ||
      Array.from(root.querySelectorAll(excluded)).some((e) => range.intersectsNode(e))
    )
      return { ...result, error: "selection_unavailable" };
    append({ text: range.toString() });
    return result;
  }
  const citation = new Map([
    ["citation_author", "author"],
    ["author", "author"],
    ["citation_title", "title"],
    ["og:title", "title"],
    ["citation_publication_date", "date"],
    ["article:published_time", "date"],
    ["citation_date", "date"],
    ["citation_doi", "doi"],
  ]);
  for (let node: Node | null = root; node && !limited; node = walker.nextNode()) {
    if (++nodes > 5000) {
      warnings.push({ code: "scan_limit" });
      break;
    }
    if (!(node instanceof Element)) continue;
    const tag = node.localName;
    if (
      options.type === "article" &&
      /^(?:h[1-6]|p|blockquote|pre|li)$/u.test(tag) &&
      !node.closest("script,style,textarea,[contenteditable]")
    ) {
      const text = tag === "pre" ? node.textContent : label(node);
      if (text) append({ tag, text });
    }
    if (options.type === "metadata" || options.type === "citation") {
      if (tag === "title" && node.parentElement?.localName === "head")
        append({ field: "title", source: "title", value: label(node) });
      if (node instanceof HTMLMetaElement) {
        const source = (node.name || node.getAttribute("property") || "").toLowerCase();
        const field = citation.get(source);
        if (field && node.content) append({ source, field, value: node.content });
        else if (
          options.type === "metadata" &&
          /^(?:description$|og:|twitter:)/u.test(source) &&
          node.content
        )
          append({ field: source, source, value: node.content });
      }
      if (node instanceof HTMLLinkElement && relation(node, "canonical")) {
        const canonical = address(node.getAttribute("href"));
        if (canonical) append({ field: "url", source: "canonical", value: canonical.href });
      }
    }
    if (
      options.type === "feeds" &&
      node instanceof HTMLLinkElement &&
      relation(node, "alternate") &&
      ["application/rss+xml", "application/atom+xml", "application/feed+json"].includes(
        node.type.trim().toLowerCase(),
      )
    ) {
      const target = address(node.getAttribute("href"));
      if (target)
        append({ source: "alternate", title: node.title, type: node.type, href: target.href });
    }
    if (
      options.type === "structured_data" &&
      node instanceof HTMLScriptElement &&
      node.type === "application/ld+json"
    ) {
      const raw = node.textContent ?? "";
      if (raw.length > 64000) {
        append({ source: "json-ld", error: "block_too_large" });
        continue;
      }
      try {
        const data = JSON.parse(raw) as Json;
        append({ source: "json-ld", data });
      } catch {
        append({ source: "json-ld", error: "invalid_block" });
      }
    }
    if (/^h[1-6]$/u.test(tag)) {
      heading = label(node);
      if (options.type === "outline")
        append({ text: heading, level: Number(tag[1]), id: node.id || null });
    }
    if (options.type === "links" && tag === "a") {
      const href = address(node.getAttribute("href"));
      if (href && (!options.external || href.origin !== location.origin))
        append({ text: label(node), href: href.href, heading });
    }
    if (options.type === "images" && node instanceof HTMLImageElement) {
      const src = address(node.currentSrc || node.getAttribute("src") || null);
      if (src && (!options.external || src.origin !== location.origin))
        append({
          alt: node.getAttribute("alt"),
          src: src.href,
          width: node.naturalWidth || null,
          height: node.naturalHeight || null,
          heading,
        });
    }
    if (options.type === "code_blocks" && tag === "pre") {
      const code = node.querySelector("code") ?? node;
      append({
        text: code.textContent ?? "",
        language: [...code.classList].find((c) => c.startsWith("language-"))?.slice(9) ?? null,
        heading,
      });
    }
    if (options.type !== "tables" || !(node instanceof HTMLTableRowElement)) continue;
    const table = node.closest("table");
    if (!table) continue;
    const section = node.parentElement;
    const state = tables.get(table) ?? { id: tables.size, headers: [], spans: [], section };
    tables.set(table, state);
    const row = node.rowIndex;
    const group = section?.localName ?? "table";
    const cells: JsonObject[] = [];
    for (const c of node.cells) {
      if (cells.length > 1024) {
        warnings.push({ code: "row_too_large", tableId: state.id, row });
        return result;
      }
      const content = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
      let text = "";
      for (let part = content.nextNode(); part; part = content.nextNode()) {
        if (part.parentElement?.closest("table") === table) text += part.textContent ?? "";
        if (text.length > 65536) break;
      }
      cells.push({
        text: text.trim(),
        header: c.localName === "th",
        scope: c.scope || null,
        columnSpan: c.colSpan,
        rowSpan: c.rowSpan,
        index: c.cellIndex,
      });
    }
    const spans = section === state.section ? state.spans.filter((s) => Number(s.until) > row) : [];
    state.section = section;
    append({
      tableId: state.id,
      caption: table.caption && root.contains(table.caption) ? label(table.caption) : null,
      row,
      group,
      cells,
      headers: state.headers,
      spans,
    });
    if (group === "thead" || (row === 0 && cells.length && cells.every((c) => c.header)))
      state.headers = [...state.headers, { row, cells }];
    // A rowspan stops at the end of this row group, including rowspan="0".
    const remaining =
      section instanceof HTMLTableSectionElement
        ? section.rows.length - node.sectionRowIndex
        : table.rows.length - row;
    state.spans = [
      ...spans,
      ...cells
        .filter((c) => c.rowSpan !== 1)
        .map((cell) => ({
          row,
          cell,
          until: row + (cell.rowSpan === 0 ? remaining : Math.min(remaining, Number(cell.rowSpan))),
        })),
    ];
  }
  if (!root.isConnected || root.ownerDocument !== document)
    return { ...result, error: "stale_document" };
  return result;
}
