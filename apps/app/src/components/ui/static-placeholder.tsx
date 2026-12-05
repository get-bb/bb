import type { HTMLAttributes } from "react";
import { Skeleton } from "@bb/shared-ui/skeleton";
import { cn } from "@bb/shared-ui/lib/utils";

export function StaticPlaceholder({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <Skeleton
      aria-hidden
      data-static-placeholder=""
      className={cn("animate-none", className)}
      {...props}
    />
  );
}
