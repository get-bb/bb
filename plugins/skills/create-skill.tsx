import { ResourceCreateButton } from "@bb/shared-ui/resource-list";
import { CREATE_SKILL_PROMPT } from "@bb/client-core";
import type { CreateSkillButtonProps } from "./contract";

const examples = (
  [
    {
      label: "PR review",
      icon: "GitPullRequest",
      description:
        "reviews a GitHub PR, checks changed files, runs focused tests, and returns blocking findings first",
    },
    {
      label: "Release notes",
      icon: "FileText",
      description:
        "turns merged PRs into concise customer-facing release notes with links and risk notes",
    },
    {
      label: "Incident debug",
      icon: "Bug",
      description:
        "collects logs, recent deploys, and failing checks before proposing the smallest fix",
    },
  ] as const
).map((example) => ({
  ...example,
  prompt: CREATE_SKILL_PROMPT + example.description + ".",
}));

export function CreateSkillButton({ onCreate }: CreateSkillButtonProps) {
  return (
    <ResourceCreateButton
      label="New bb skill"
      templates={examples}
      onCreate={onCreate}
    />
  );
}
