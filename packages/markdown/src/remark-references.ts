import type { Nodes, Root } from "mdast";
import {
  parsePreparedMarkdown,
  prepareMarkdownForParse,
  referenceLabelOptions,
  resolveMarkdownParseOptions,
  type MarkdownParseOptions,
} from "./parse.js";
import { labelReferences, type RemarkReferencesOptions } from "./references.js";
import type { MarkdownReferenceLabel } from "./reference-types.js";

declare module "mdast" {
  interface Data {
    bbReference?: MarkdownReferenceLabel | undefined;
  }
}

export function remarkReferences(options: RemarkReferencesOptions) {
  return (tree: Root, file: { value: unknown }): void => {
    labelReferences(
      tree,
      typeof file.value === "string" ? file.value : "",
      options,
      (node, label) => {
        node.data = { ...node.data, bbReference: label };
      },
    );
  };
}

export function referenceLabelsInTree(tree: Root): MarkdownReferenceLabel[] {
  const labels: MarkdownReferenceLabel[] = [];
  const visit = (node: Nodes): void => {
    if (node.data?.bbReference !== undefined) {
      labels.push(node.data.bbReference);
    }
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(tree);
  return labels;
}

export function parseMarkdown(
  text: string,
  parseOptions: MarkdownParseOptions = {},
): Root {
  const options = resolveMarkdownParseOptions(parseOptions);
  const prepared = prepareMarkdownForParse(text, options);
  const tree = parsePreparedMarkdown(prepared, options);
  remarkReferences(referenceLabelOptions(prepared, options))(tree, {
    value: prepared.body,
  });
  return tree;
}
