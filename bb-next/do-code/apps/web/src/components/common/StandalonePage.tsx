import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import type { ReactNode } from "react";

/** What the page is about; it names the page for styling and tests, not a colour wash. */
export type StandalonePageTone = "pairing" | "error" | "brand";

/**
 * The frame of a page outside the app (sign-in, an invitation, pairing a computer, a fatal
 * error): one Astryx card centered on the body wash.
 */
export function StandalonePage({
  tone,
  masthead,
  children,
}: {
  readonly tone: StandalonePageTone;
  readonly masthead?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    // #root never scrolls, so the page owns its scroll. Safe centering keeps a
    // card taller than the viewport anchored at the top instead of clipping it.
    <div
      className="h-full overflow-y-auto bg-(--color-background-body) text-foreground"
      data-standalone-page={tone}
    >
      <div className="flex min-h-full items-center-safe justify-center px-4 py-10 sm:px-6">
        <Card width="100%" maxWidth={560} padding={0} elevation="low" className="overflow-hidden">
          <section>
            {masthead}
            <div className="p-6 sm:p-8">{children}</div>
          </section>
        </Card>
      </div>
    </div>
  );
}

export function StandalonePageHeader({
  eyebrow,
  title,
  description,
}: {
  readonly eyebrow: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Text type="supporting" color="secondary" weight="medium">
        {eyebrow}
      </Text>
      <Heading level={1}>{title}</Heading>
      <Text type="body" color="secondary" as="p">
        {description}
      </Text>
    </div>
  );
}
