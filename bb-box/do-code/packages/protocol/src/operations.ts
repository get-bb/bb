/**
 * An operation's name in bb box's catalog: Do Code's own, with each part that has a "-" in it
 * written in camel case, since a catalog's names are parts of letters and digits, each starting
 * with a letter (docs/protocol/1-manifest.md). `model-access.startSignIn` is
 * `modelAccess.startSignIn`; a name without a "-" is the same in both. The page calls an
 * operation by this name, and the backend serves it by this name.
 */
export const catalogOperationName = (name: string): string =>
  name
    .split(".")
    .map((part) =>
      part.replace(/-+([a-z0-9])/gi, (_, next: string) => next.toUpperCase()),
    )
    .join(".");
