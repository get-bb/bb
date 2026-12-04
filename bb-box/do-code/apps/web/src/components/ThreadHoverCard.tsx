import type { ReactNode } from "react";

/**
 * What a hover card about a thread says: its title, a few facts in small rows, and an optional
 * footer. The content of an Astryx `HoverCard` (or `Tooltip`), which draws the surface.
 */
export function ThreadHoverCard({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 max-w-80 flex-col gap-2 text-left whitespace-normal">
      <div className="min-w-0 truncate text-xs leading-tight font-medium text-foreground">
        {title}
      </div>
      <div className="grid gap-1.5 pl-0.5 text-xs text-muted-foreground">
        {children}
      </div>
      {footer}
    </div>
  );
}
