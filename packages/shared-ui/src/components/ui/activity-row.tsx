import type { ReactNode } from "react";
import { ActivityMotion } from "./activity-motion";
import {
  activityIconClass,
  activityTextClass,
  type ActivityRowState,
} from "./activity-row-styles";
import type { IconName } from "./icon";

export function ActivityRowIcon({
  state,
  name,
  className,
}: {
  state: ActivityRowState;
  name: IconName;
  className?: string;
}) {
  return (
    <ActivityMotion
      motion="shine"
      active={state === "active"}
      icon={name}
      iconClassName={activityIconClass(state, className)}
      aria-hidden
    />
  );
}

export function ActivityRowText({
  state,
  className,
  title,
  children,
}: {
  state: ActivityRowState;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <ActivityMotion
      motion="shine"
      active={state === "active"}
      className={activityTextClass(state, className)}
      title={title}
    >
      {children}
    </ActivityMotion>
  );
}
