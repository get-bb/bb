import {
  component,
  defineService,
  local,
  reactHook,
  slot,
  state,
} from "@get-bb/plugin";
import { z } from "zod";
import type { MarkdownProps } from "@get-bb/plugin/ui";
import type { ReactNode } from "react";

export type SkillDetailTitleBadge = {
  label: string;
  tooltip: ReactNode;
  accessibleLabel?: string;
};

export type SkillDetailContentState =
  | { kind: "loading" }
  | { kind: "error"; message: string; onRetry: () => void }
  | { kind: "ready"; content: string };

export interface SkillDetailViewProps {
  leading?: ReactNode;
  title: string;
  path: string;
  pathHref?: string;
  titleBadge?: SkillDetailTitleBadge;
  headerActions?: ReactNode;
  overflowMenu?: ReactNode;
  files: readonly string[];
  selectedPath: string;
  onSelectFile: (path: string) => void;
  contentState: SkillDetailContentState;
  footer?: ReactNode;
  markdownDocument?: MarkdownProps["document"];
}

export interface CreateSkillButtonProps {
  onCreate: (prompt?: string) => void;
}

export interface SkillFile {
  hostId: string | null;
  canOpen: boolean;
  open: () => void;
}

export const SkillsScreen = defineService("bb--skills", {
  marketplace: state({
    access: "everyone",
    description: "Whether a plugin that finds new skills is on.",
    output: z.boolean(),
  }),
});

export const SkillsView = defineService(
  "bb--skills/view",
  {
    browse: slot<{ registrySkillId: string | null }>(),
    openRegistrySkill: local<(registrySkillId: string) => void>(),
    openSkill: local<(skillId: string) => void>(),
    CreateButton: component<CreateSkillButtonProps>(),
    DetailView: component<SkillDetailViewProps>(),
    useSkillFile: reactHook<(path: string) => SkillFile>(),
  },
  { on: "app", version: "1.1" },
);
