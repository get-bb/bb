import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

/**
 * The main view of the app shell: the one surface in front of the chrome. On a wide screen it
 * is a rounded container standing in from the window's edges beside the rail and the sidebar
 * (index.css, `.shell-main`); on a phone it fills the window. Every page under the shell draws
 * itself in one, as the app's single `<main>` landmark.
 *
 * `data-slot="sidebar-inset"` is kept for the code and tests that find the main view by it.
 */
export function ShellMain({ className, ...props }: ComponentProps<"main">) {
  return (
    <main
      data-slot="sidebar-inset"
      className={cn(
        "shell-main relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden overscroll-y-none bg-background text-foreground",
        className,
      )}
      {...props}
    />
  );
}
