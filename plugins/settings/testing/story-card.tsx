import type { ReactNode } from "react";
import { Dialog } from "@bb/shared-ui/dialog";

export function StoryCard({ children }: { children: ReactNode }) {
  return <div className="m-6 flex flex-col">{children}</div>;
}

export function StoryRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[210px_minmax(0,1fr)] items-start gap-x-4 px-4 py-3">
      <div className="flex min-w-0 flex-col gap-0.5 text-muted-foreground">
        <span className="text-sm">{label}</span>
        <span className="text-xs break-words">{hint}</span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        {children}
      </div>
    </div>
  );
}

export function DialogStage({ children }: { children: ReactNode }) {
  return (
    <Dialog open>
      <div className="grid w-full max-w-lg gap-4 rounded-lg border bg-background p-6 shadow-lg">
        {children}
      </div>
    </Dialog>
  );
}
