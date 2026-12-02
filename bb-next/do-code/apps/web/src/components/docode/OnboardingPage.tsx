/**
 * Do Code's own: the frame of the sign-in page and the first run. One small Astryx card on the
 * body wash, with as few words on it as will do.
 */
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export function OnboardingPage({
  step,
  steps,
  className,
  children,
}: {
  /** Which step of the first run this is, from 0; none on the sign-in page. */
  readonly step?: number;
  readonly steps?: number;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    // #root never scrolls, so the page owns its scroll; safe centering keeps a card taller
    // than the window anchored at the top.
    <div className="h-full overflow-y-auto bg-(--color-background-body) text-foreground">
      <div className="flex min-h-full items-center-safe justify-center px-4 py-10">
        <Card width="100%" maxWidth={400} padding={6} elevation="low">
          <section className={className}>
            {step !== undefined && steps !== undefined ? (
              <div
                className="mb-6 flex gap-1"
                aria-label={`Step ${step + 1} of ${steps}`}
                role="img"
              >
                {Array.from({ length: steps }, (_, index) => (
                  <i
                    key={index}
                    className={cn(
                      "h-0.5 flex-1 rounded-full transition-colors duration-500",
                      index <= step ? "bg-foreground" : "bg-border",
                    )}
                  />
                ))}
              </div>
            ) : null}
            {children}
          </section>
        </Card>
      </div>
    </div>
  );
}

export function OnboardingHeading({
  title,
  children,
}: {
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <>
      <Heading level={1}>{title}</Heading>
      {children ? (
        <Text type="body" color="secondary" as="p" className="mt-1.5">
          {children}
        </Text>
      ) : null}
    </>
  );
}

/** A list in one rounded box, a hairline between its rows. */
export function OnboardingList({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      aria-label={label}
      role="list"
      className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background"
    >
      {children}
    </div>
  );
}

export function OnboardingRow({
  icon,
  title,
  detail,
  mono = false,
  action,
  children,
}: {
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  /** The detail is a machine's facts, set in the code face. */
  readonly mono?: boolean;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div role="listitem">
      <div className="flex min-h-12 items-center gap-3 py-2 pr-2.5 pl-3.5">
        {icon ? <span className="flex size-4 shrink-0 text-muted-foreground">{icon}</span> : null}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm">{title}</div>
          {detail ? (
            <div
              className={cn(
                "truncate text-muted-foreground",
                mono ? "font-mono text-[11px]" : "text-xs",
              )}
            >
              {detail}
            </div>
          ) : null}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}
