/**
 * What an app's frame may do (docs/protocol/4-frames.md, "What a frame may do"): the one place
 * for the sandbox flags, which the header on every app file and on every open-route answer and
 * the `sandbox` attribute of the shell's `<iframe>` all say, and for the permissions the
 * `<iframe>` grants.
 *
 * The rule: an app may be given what it needs as long as it cannot reach the platform's data or
 * reach into the shell. So never `allow-same-origin` (the app would be the platform's origin),
 * and nothing that navigates or scripts the shell (`allow-top-navigation` in every form).
 *
 * No Node import here: the shell is built from it too.
 */

/** The sandbox flags, each inside the rule; page 4 has the whole list and why. */
export const sandboxFlags = [
  "allow-scripts",
  "allow-forms",
  "allow-downloads",
  "allow-modals",
  "allow-pointer-lock",
  "allow-popups",
  // A tab the app opens is an ordinary tab: on another site, that site as it is; on the
  // platform's own address, a page the platform serves, which the frame cannot read or script.
  "allow-popups-to-escape-sandbox",
] as const;

/** The flags as the `sandbox` attribute takes them. */
export const sandboxAttribute = sandboxFlags.join(" ");

/**
 * The `sandbox` attribute of the shell's `<iframe>` on a page that is (`secure`) or is not a
 * secure context. A tab that escapes the sandbox is kept from reaching back into the shell's tab
 * only by the shell's `Cross-Origin-Opener-Policy`, which a browser ignores outside a secure
 * context (plain http on a name that is not loopback): there, tabs the app opens stay
 * sandboxed.
 */
export const frameSandbox = (secure: boolean) =>
  secure
    ? sandboxAttribute
    : sandboxFlags
        .filter((flag) => flag !== "allow-popups-to-escape-sandbox")
        .join(" ");

/** The flags as a `Content-Security-Policy` directive. */
export const sandboxPolicy = `sandbox ${sandboxAttribute}`;

/**
 * What the `<iframe>` grants (its `allow`): permissions that are the app's to use. Not
 * `clipboard-read`: a browser keeps the person's "Allow" for the platform's address, so one
 * app's grant would let every app's frame read the clipboard, at any time. A paste reaches the
 * frame through the `paste` event without it.
 */
export const framePermissions = ["clipboard-write", "fullscreen"] as const;

/**
 * The permissions as the `allow` attribute takes them. `*`, not the default `'src'`: the frame's
 * document has an opaque origin, which `'src'` does not match in every browser; and nothing but
 * the platform's own pages can load in the frame (`frame-src 'self'`).
 */
export const allowAttribute = framePermissions
  .map((name) => `${name} *`)
  .join("; ");
