import type { ReactNode } from "react";

export function ProjectDefaultRow({
  label,
  description,
  children,
}: {
  label: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-settings-anchor={label}
      className="@container/settings py-2.5 first:pt-0 last:pb-0"
    >
      <div className="flex flex-col gap-2 @min-[36rem]/settings:flex-row @min-[36rem]/settings:items-center @min-[36rem]/settings:gap-5">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-foreground">{label}</p>
          {description === undefined ? null : (
            <div className="mt-0.5 text-xs leading-snug text-subtle-foreground/75">
              {description}
            </div>
          )}
        </div>
        <div className="-ml-1 flex min-h-8 shrink-0 flex-wrap items-center gap-1 @min-[36rem]/settings:-mr-1 @min-[36rem]/settings:ml-0 @min-[36rem]/settings:justify-end">
          {children}
        </div>
      </div>
    </div>
  );
}

export function ProjectDefaultWarning({ children }: { children: string }) {
  return <span className="text-destructive-text">{children}</span>;
}

export function notSetDescription(fallback: string | null): string {
  return fallback === null ? "Not set." : `Not set. ${fallback}`;
}
