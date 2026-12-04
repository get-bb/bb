import { RefreshIcon } from "~/components/common/RefreshIcon";
import {
  ensureClientSettingsHydrated,
  useClientSettingsHydrationStatus,
} from "../../hooks/useSettings";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";

/**
 * do-code: the app is drawn once this browser's settings are read. There is no first-run
 * wizard to decide on: a server that cannot be reached is said so by the pages themselves
 * (`ServerUnreached.tsx`).
 */
export function FirstRunGate({
  children,
}: {
  readonly children: React.ReactNode;
}) {
  const hydrationStatus = useClientSettingsHydrationStatus();
  if (hydrationStatus === "failed" || hydrationStatus === "retrying") {
    return <FirstRunRecovery retrying={hydrationStatus === "retrying"} />;
  }
  if (hydrationStatus !== "ready") return null;
  return children;
}

function FirstRunRecovery({ retrying }: { readonly retrying: boolean }) {
  return (
    <main className="flex h-dvh min-h-0 items-center justify-center bg-background px-6 text-foreground">
      <EmptyState
        headingLevel={1}
        title="Could not read settings"
        description="Your saved settings could not be loaded."
        actions={
          <Button
            label="Retry"
            size="sm"
            variant="secondary"
            icon={<RefreshIcon refreshing={retrying} />}
            isLoading={retrying}
            onClick={() => {
              void ensureClientSettingsHydrated().catch(() => undefined);
            }}
          />
        }
      />
    </main>
  );
}
