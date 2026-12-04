import type { EnvironmentMachineKind } from "@do-code/shared/types";

/** Do Code's constants for the web app. */

/** The product's name wherever a person reads it on first paint. */
export const DO_CODE_APP_NAME = "Do Code";

/**
 * How large a picture attached to a message may be, in bytes; a larger one is scaled down in
 * the browser before it is sent. A message carries up to four pictures, and the server keeps a
 * message's pictures in the message's own row.
 */
export const DO_CODE_MAX_IMAGE_BYTES = 170_000;

/**
 * How large a picture attached to a message is made when it has to be scaled down: a longest
 * edge of 1568 pixels and 1.15 megapixels, which is what Anthropic scales a larger picture to
 * before the model sees it, and about what other providers keep (the daemon makes a picture the
 * agent reads on a machine the same size: `IMAGE_MAX_EDGE` in `@do-code/protocol`). A larger
 * edge would be pixels the model never sees, and would leave fewer bytes for each pixel.
 */
export const DO_CODE_IMAGE_SIZE_LIMITS = {
  maxDimension: 1568,
  maxPixels: 1_150_000,
} as const;

// The terminal drawer, the right panel and the diff tab are served from a thread's machine, so
// their shortcuts are on. There is no in-app browser, so the preview shortcuts (zoom, the
// address bar) are hidden.
const HIDDEN_COMMAND_PREFIXES = ["preview.", "usage."];
const HIDDEN_COMMANDS: ReadonlySet<string> = new Set([
  "filePicker.toggle",
  "projectSearch.toggle",
  // Finding in a thread was the server's; the browser's own Find stays.
  "chat.find",
  "editor.openFavorite",
  "chat.newWithoutProject",
  "composer.host",
  "composer.cycleHost",
  "composer.workspace",
  "composer.previousWorktree",
  "composer.branch",
]);

/** The operation of Do Code's backend a command calls, for those that call one. */
const COMMAND_OPERATION: Readonly<Record<string, string>> = {
  "thread.settle": "threads.settle",
  "thread.pin": "threads.pin",
  "thread.steerQueuedMessage": "threads.queuePromote",
  "thread.editQueuedMessage": "threads.queueEdit",
};

/**
 * Keybindings without the commands that open something Do Code does not have, or call an
 * operation its backend does not serve here (`serves`), so that a shortcut does not reach a
 * dead panel or a refusal and the Keybindings page does not list it.
 */
export function withoutDoCodeHiddenCommands<
  T extends { readonly command: string },
>(
  keybindings: ReadonlyArray<T>,
  serves: (op: string) => boolean = () => true,
): ReadonlyArray<T> {
  return keybindings.filter((binding) => {
    const op = COMMAND_OPERATION[binding.command];
    return (
      !HIDDEN_COMMANDS.has(binding.command) &&
      !HIDDEN_COMMAND_PREFIXES.some((prefix) =>
        binding.command.startsWith(prefix),
      ) &&
      (op === undefined || serves(op))
    );
  });
}

/** What kind of machine Do Code's one server is. */
export const DO_CODE_MACHINE: EnvironmentMachineKind = "cloud";
