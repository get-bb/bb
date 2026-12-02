import type { EnvironmentMachineKind } from "@do-code/shared/types";

/** Do Code's constants for the web app. */

/** The product's name wherever a person reads it on first paint. */
export const DO_CODE_APP_NAME = "Do Code";

/**
 * Where the server mounts Better Auth: the account routes (sign-in, sign-up, sign-out) live
 * under this prefix, not Better Auth's default `/api/auth`.
 */
export const ACCOUNT_API_PREFIX = "/api/account";

/**
 * How large a picture attached to a message may be, in bytes; a larger one is scaled down in
 * the browser before it is sent. A message carries up to four pictures as base64 inside one
 * socket message, which on Cloudflare may be 1 MiB; and the server keeps a message's pictures
 * in the message's own row.
 */
export const DO_CODE_MAX_IMAGE_BYTES = 170_000;

/**
 * How large a picture attached to a message is made when it has to be scaled down: a longest
 * edge of 1568 pixels and 1.15 megapixels, which is what Anthropic scales a larger picture to
 * before the model sees it, and about what other providers keep (the daemon makes a picture the
 * agent reads on a machine the same size: `IMAGE_MAX_EDGE` in `@do-code/protocol`). A larger
 * edge would be pixels the model never sees, and would leave fewer bytes for each pixel.
 */
export const DO_CODE_IMAGE_SIZE_LIMITS = { maxDimension: 1568, maxPixels: 1_150_000 } as const;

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

/**
 * Keybindings without the commands that open something Do Code does not have, so that a
 * shortcut does not reach a dead panel and the Keybindings page does not list it.
 */
export function withoutDoCodeHiddenCommands<T extends { readonly command: string }>(
  keybindings: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return keybindings.filter(
    (binding) =>
      !HIDDEN_COMMANDS.has(binding.command) &&
      !HIDDEN_COMMAND_PREFIXES.some((prefix) => binding.command.startsWith(prefix)),
  );
}

/** What kind of machine Do Code's one server is. */
export const DO_CODE_MACHINE: EnvironmentMachineKind = "cloud";
