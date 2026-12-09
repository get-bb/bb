import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";
import { useActivityMotion } from "./activity-motion";

export function Skeleton({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  const {
    attach,
    className: pulseClassName,
    "data-motion": dataMotion,
  } = useActivityMotion("pulse");
  return (
    <div
      ref={attach}
      data-motion={dataMotion}
      className={cn(
        pulseClassName,
        "rounded-md bg-surface-selected",
        className,
      )}
      {...props}
    />
  );
}
