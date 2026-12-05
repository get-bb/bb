import type { ComposerInsertPart, ComposerMention } from "@get-bb/plugin-sdk";
import { pathMentionResource } from "@bb/client-core";

function quoteResourceName(name: string): string {
  return JSON.stringify(name);
}

function pathMention(
  path: string,
  entryKind: "file" | "directory",
): ComposerMention {
  return {
    from: 0,
    to: 0,
    ...pathMentionResource({ path, source: "workspace", entryKind }),
  };
}

export function buildPluginEditThreadPrompt({
  name,
  path,
}: {
  name: string;
  path: string;
}): ComposerInsertPart[] {
  return [
    `Edit the bb plugin ${quoteResourceName(name)} at `,
    pathMention(path, "directory"),
    ". I want to ",
  ];
}
