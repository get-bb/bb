import type { Heading, Nodes, Root } from "mdast";
import type {} from "mdast-util-to-hast";
import { visit } from "unist-util-visit";

function headingText(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (!("children" in node)) return "";
  return node.children.map(headingText).join("");
}

function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /gu, "-");
}

export function remarkHeadingIds() {
  return (tree: Root) => {
    const used = new Map<string, number>();
    visit(tree, "heading", (node: Heading) => {
      const base = slugifyHeading(headingText(node));
      if (base.length === 0) return;
      const count = used.get(base) ?? 0;
      used.set(base, count + 1);
      node.data = {
        ...node.data,
        hProperties: {
          ...node.data?.hProperties,
          id: count === 0 ? base : `${base}-${count}`,
        },
      };
    });
  };
}
