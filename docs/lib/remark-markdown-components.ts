import { join, parse, relative, sep } from "node:path";
import { replaceSource } from "fumadocs-core/mdx-plugins/stringifier";
import { getSlugs } from "fumadocs-core/source";
import type { ContentLinksOptions } from "fumadocs-extras/llms";
import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import type { VFile } from "vfile";
import { basePath, siteOrigin } from "../site.config.ts";
import { i18n } from "./i18n.ts";
import { media, mediaFile, type MediaName } from "./media.ts";

function isRecording(name: string): name is MediaName {
  return Object.hasOwn(media, name);
}

/** Convert interactive MDX components to portable Markdown without changing their HTML. */
export function remarkMarkdownComponents({ dir, markdownUrl }: ContentLinksOptions) {
  return (tree: Root, file: VFile) => {
    const path = parse(relative(dir, file.path));
    const suffix = i18n.languages.find((lang) => path.name.endsWith(`.${lang}`));
    const locale = suffix ?? i18n.defaultLanguage;
    const stem = suffix ? path.name.slice(0, -suffix.length - 1) : path.name;
    const source = join(path.dir, stem + path.ext)
      .split(sep)
      .join("/");
    const article = markdownUrl(getSlugs(source), locale);
    // Several articles share heading IDs in llms-full.txt. Keep the article with each fragment.
    visit(tree, "link", (node) => {
      if (!node.url.startsWith("#")) return;
      const title = node.title ? ` ${JSON.stringify(node.title)}` : "";
      replaceSource(
        file,
        node,
        (s) => `[${s.inner(node)}](${article}${node.url}${title})`,
        "markdown",
      );
    });
    visit(tree, "mdxJsxTextElement", (node) => {
      if (node.name === "UnixShell" || node.name === "PowerShell" || node.name === "BrowserLogo")
        replaceSource(file, node, "", "markdown");
    });
    visit(tree, "mdxFlowExpression", (node) => {
      if (node.data?.estree?.body.length === 0) replaceSource(file, node, "", "markdown");
    });
    visit(tree, "mdxJsxFlowElement", (node) => {
      if (!node.name) return;
      if (["Tabs", "Cards", "Accordions", "Steps", "Step", "StoreLinks"].includes(node.name)) {
        replaceSource(file, node, (s) => s.inner(node).trim() + "\n", "markdown");
        return;
      }
      const props = new Map<string, string | null>();
      for (const attr of node.attributes) {
        if (
          attr.type === "mdxJsxAttribute" &&
          (typeof attr.value === "string" || attr.value === null)
        )
          props.set(attr.name, attr.value);
      }
      if (["Tab", "Accordion", "Callout", "Card"].includes(node.name)) {
        const title = props.get(node.name === "Tab" ? "value" : "title");
        if (!title) return;
        const target = props.get("href");
        const href = target ? new URL(target, article).href : undefined;
        const label = href ? `[${title}](${href})` : `**${title}**`;
        const id = props.get("id");
        const heading = id ? `${label} [#${id}]` : label;
        replaceSource(
          file,
          node,
          (s) =>
            [heading, props.get("description"), s.inner(node)].filter(Boolean).join("\n\n") + "\n",
          "markdown",
        );
        return;
      }
      if (node.name !== "Figure" && node.name !== "Demo") return;
      const alt = props.get("alt")?.replaceAll(/([\\[\]])/gu, "\\$1");
      if (!alt) throw new Error(`${file.path}: <${node.name}> requires alt text`);
      let markdown: string;
      if (node.name === "Figure") {
        const src = props.get("src");
        if (!src) throw new Error(`${file.path}: <Figure> requires a source`);
        const url = src.startsWith("/") ? `${siteOrigin}${basePath}${src}` : src;
        markdown = `![${alt}](${url})`;
        const caption = props.get("caption");
        if (caption) markdown += `\n\n${caption}`;
      } else {
        const name = props.get("name");
        if (!name || !isRecording(name)) throw new Error(`${file.path}: unknown demo ${name}`);
        const url = `${siteOrigin}${basePath}/media/${mediaFile(name, locale)}`;
        const poster = `![${alt}](${url}.png)`;
        markdown = props.has("still") ? poster : `[${poster}](${url}.mp4)`;
      }
      replaceSource(file, node, markdown, "markdown");
    });
  };
}
