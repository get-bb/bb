import type { ComposerInsertPart } from "@get-bb/plugin-sdk";
import { pathMentionResource } from "@bb/client-core";

export function buildSkillEditThreadPrompt({
  id,
  name,
  path,
}: {
  id: string;
  name: string;
  path: string;
}): ComposerInsertPart[] {
  return [
    `Edit the bb skill ${JSON.stringify(name)} (ID ${id}) at `,
    {
      from: 0,
      to: 0,
      ...pathMentionResource({ path, source: "workspace", entryKind: "file" }),
    },
    `. Inspect it with bb skill show ${id} --json and pass that revision to bb skill update when saving. I want to `,
  ];
}
