import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";

/**
 * An Astryx link's anchor (`as` on IconButton, Button, Link...) that navigates in the app's
 * router: the `href` it is given is an app path. A modified or middle click keeps the browser's
 * meaning, as TanStack's `Link` does.
 */
export function RouterAnchor({ href, ...props }: ComponentProps<"a">) {
  const linkProps = { ...props, to: href } as ComponentProps<typeof Link>;
  return <Link {...linkProps} />;
}
