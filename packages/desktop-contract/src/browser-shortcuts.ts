import {
  THREAD_JUMP_APP_COMMAND_IDS,
  appShortcutSchema,
  keyboardPlatform,
  matchesAppShortcut,
  normalizeAppShortcutInputKey,
  pluginCommandIdSchema,
  type AppShortcutInput,
  type KeyboardCommandId,
} from "@bb/domain";
import { z } from "zod";

const browserShortcutCommandSchema = z.union([
  z.enum(THREAD_JUMP_APP_COMMAND_IDS),
  pluginCommandIdSchema,
]);
type BrowserShortcutCommand = z.infer<typeof browserShortcutCommandSchema>;

export function isBrowserShortcutCommand(
  command: KeyboardCommandId,
): command is BrowserShortcutCommand {
  return (
    command.startsWith("plugin:") ||
    THREAD_JUMP_APP_COMMAND_IDS.some((jump) => jump === command)
  );
}

export const BB_DESKTOP_BROWSER_MAX_SHORTCUTS = 1024;

export const bbDesktopBrowserShortcutsSchema = z
  .array(
    z
      .object({
        command: browserShortcutCommandSchema.nullable(),
        shortcut: appShortcutSchema,
      })
      .strict(),
  )
  .max(BB_DESKTOP_BROWSER_MAX_SHORTCUTS);

export type BbDesktopBrowserShortcuts = z.infer<
  typeof bbDesktopBrowserShortcutsSchema
>;

export const bbDesktopBrowserShortcutInvocationSchema = z
  .object({
    command: browserShortcutCommandSchema,
    input: z
      .object({
        altKey: z.boolean(),
        code: z.string().max(32),
        ctrlKey: z.boolean(),
        key: z.string().max(32),
        metaKey: z.boolean(),
        shiftKey: z.boolean(),
      })
      .strict(),
  })
  .strict();

export type BbDesktopBrowserShortcutInvocation = z.infer<
  typeof bbDesktopBrowserShortcutInvocationSchema
>;

export function resolveBbDesktopBrowserShortcut(
  input: AppShortcutInput,
  platform: string,
  bindings: BbDesktopBrowserShortcuts,
): BrowserShortcutCommand | null {
  const isMac = keyboardPlatform(platform) === "mac";
  if (!input.metaKey && !input.ctrlKey) return null;
  if (!isMac && input.ctrlKey && input.altKey && !input.metaKey) return null;
  if (
    !input.altKey &&
    !(input.metaKey && input.ctrlKey) &&
    /^[acvxyz]$/u.test(normalizeAppShortcutInputKey(input).toLowerCase())
  ) {
    return null;
  }
  for (let index = bindings.length - 1; index >= 0; index -= 1) {
    const binding = bindings[index];
    if (binding && matchesAppShortcut(input, binding.shortcut, isMac)) {
      return binding.command;
    }
  }
  return null;
}
