import { defineService, local } from "./contract.js";

export interface Shortcut {
  key: string;
  mod?: boolean;
  meta?: boolean;
  control?: boolean;
  alt?: boolean;
  shift?: boolean;
}
interface Command {
  id: string;
  title: string;
  defaultShortcut?: Shortcut;
}
export interface CommandTarget {
  readonly threadId: string | null;
  readonly projectId: string | null;
}
export interface AppCommand extends Command {
  keyScope?: "pluginPage";
  isAvailable?(target: CommandTarget): boolean;
  run(target: CommandTarget): void | Promise<void>;
}

type Placement = { projectId: string; environmentId: string | null };
export type ComposerScope =
  | ({ kind: "thread"; threadId: string } & Placement)
  | ({
      kind: "queued-message";
      threadId: string;
      queuedMessageId: string;
    } & Placement)
  | { kind: "new-thread"; projectId: string | null }
  | {
      kind: "threads";
      threadIds: readonly string[];
      projectId: string | null;
      environmentId: string | null;
    };
export interface ComposerTarget {
  readonly scope: Readonly<ComposerScope>;
  readonly layout: "expanded" | "compact";
  readonly isEmpty: boolean;
  readonly isRunning: boolean;
  readonly isSubmitting: boolean;
}
export interface ComposerInvocation extends ComposerTarget {
  insertText(text: string): void;
  focus(): void;
}
export interface ComposerCommand extends Command {
  scopes?: readonly ComposerScope["kind"][];
  isAvailable?(target: ComposerTarget): boolean;
  run(target: ComposerInvocation): void | Promise<void>;
}

export const AppCommands = defineService(
  "plugin/commands",
  {
    register: local<(command: AppCommand) => void>(),
  },
  { on: "app" },
);
export const ComposerCommands = defineService(
  "plugin/composer-commands",
  {
    register: local<(command: ComposerCommand) => void>(),
  },
  { on: "app" },
);
