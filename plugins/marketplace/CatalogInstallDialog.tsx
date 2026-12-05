import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type PluginCatalogInstallPlan,
  type PluginCatalogResolvedSource,
  type PluginInstallJob,
} from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { Icon } from "@bb/shared-ui/icon";
import { pluginAdminErrorMessage } from "./plugin-admin-error";
import { applyPluginInstallJob } from "./install-jobs";
import { useCatalogInstallPlan } from "./data";
import { useSdk } from "@get-bb/plugin-sdk/app";
import { CatalogEntryIcon, FullTrustWarning } from "./plugin-ui";

export type CatalogInstallTarget = {
  entryId: string;
  marketplace: string;
  pluginId: string;
  publisherLabel: string;
  displayName: string;
  icon: string | null;
  iconUrl: string | null;
  iconTinted: boolean;
  source: string;
};

function catalogInstallDescription(
  source: string,
  publisherLabel: string,
): string {
  if (source.startsWith("builtin:")) {
    return "Install this plugin, bundled with BB.";
  }
  if (source.startsWith("npm:")) {
    return `Install this ${publisherLabel} plugin from its listed npm package.`;
  }
  return `Install this ${publisherLabel} plugin from its listed source repository.`;
}

interface CatalogInstallDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInstallStarted?: (job: PluginInstallJob) => void;
  initial: CatalogInstallTarget | null;
}

export function CatalogInstallDialog({
  open,
  onOpenChange,
  onInstallStarted,
  initial,
}: CatalogInstallDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open && initial !== null ? (
          <CatalogInstallDialogContent
            initial={initial}
            onOpenChange={onOpenChange}
            onInstallStarted={onInstallStarted}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function resolvedSourceRows(
  source: PluginCatalogResolvedSource,
): { label: string; value: string; href?: string }[] {
  if (source.kind === "npm") {
    return [
      {
        label: "npm package",
        value: `${source.package}@${source.range ?? source.tag ?? "latest"}`,
      },
      ...(source.registry === undefined
        ? []
        : [{ label: "registry", value: source.registry }]),
    ];
  }
  return [
    { label: "repository", value: source.url, href: source.url },
    ...(source.subdir === undefined
      ? []
      : [{ label: "subdirectory", value: source.subdir }]),
    ...(source.ref === undefined ? [] : [{ label: "ref", value: source.ref }]),
    ...(source.range === undefined
      ? []
      : [
          {
            label: "semver range",
            value:
              source.tagPrefix === undefined
                ? source.range
                : `${source.range} (tags ${source.tagPrefix}vX.Y.Z)`,
          },
        ]),
    ...(source.resolvedTag === undefined
      ? []
      : [{ label: "resolves to tag", value: source.resolvedTag }]),
    ...(source.resolvedCommit === undefined
      ? []
      : [{ label: "resolves to commit", value: source.resolvedCommit }]),
    ...(source.unresolvedReason === undefined
      ? []
      : [{ label: "not resolved", value: source.unresolvedReason }]),
  ];
}

function MarketplaceSourceDisclosure({
  plan,
  pending,
  error,
  onRetry,
}: {
  plan: PluginCatalogInstallPlan | undefined;
  pending: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  if (pending) {
    return (
      <p className="text-2xs text-subtle-foreground" role="status">
        Resolving the listed source…
      </p>
    );
  }
  if (error !== null && error !== undefined) {
    const status =
      error instanceof Error &&
      "status" in error &&
      typeof error.status === "number"
        ? error.status
        : null;
    const retryable =
      status === null || status === 408 || status === 429 || status >= 500;
    const message =
      status === 401 || status === 403
        ? "Source access denied. Check repository permissions."
        : status === 404
          ? "Source not found. Check the marketplace listing."
          : retryable
            ? "Source unavailable. Try again."
            : "Invalid source. Check the marketplace listing.";
    return (
      <div
        className="flex items-center gap-3 rounded-md border border-warning/20 bg-warning/5 p-3"
        role="alert"
      >
        <Icon
          name="AlertTriangle"
          className="size-4 shrink-0 text-warning-text"
          aria-hidden
        />
        <p className="min-w-0 flex-1 text-xs leading-normal text-foreground">
          {message}
        </p>
        {retryable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 px-2 text-xs"
            onClick={onRetry}
          >
            Retry
          </Button>
        ) : null}
      </div>
    );
  }
  if (plan === undefined || plan.kind !== "marketplace") return null;
  const author =
    plan.author.url === null ? null : (
      <a
        href={plan.author.url}
        target="_blank"
        rel="noreferrer"
        className="underline underline-offset-2"
      >
        {plan.author.name}
      </a>
    );
  return (
    <div className="space-y-1.5 rounded-md border border-border bg-muted/30 px-3 py-2">
      <p className="text-2xs text-subtle-foreground">
        Listed by{" "}
        <span className="text-foreground">{plan.marketplaceDisplayName}</span>
        {plan.official
          ? ". BB does not review its plugins."
          : ", a third-party marketplace that BB does not review."}
      </p>
      <dl className="space-y-0.5">
        <div className="flex gap-2">
          <dt className="w-28 shrink-0 text-2xs text-subtle-foreground">
            author
          </dt>
          <dd className="min-w-0 break-all font-mono text-2xs text-foreground">
            {author ?? plan.author.name}
          </dd>
        </div>
        {resolvedSourceRows(plan.resolvedSource).map((row) => (
          <div key={row.label} className="flex gap-2">
            <dt className="w-28 shrink-0 text-2xs text-subtle-foreground">
              {row.label}
            </dt>
            <dd className="min-w-0 break-all font-mono text-2xs text-foreground">
              {row.href === undefined ? (
                row.value
              ) : (
                <a
                  href={row.href}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  {row.value}
                </a>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function CatalogInstallDialogContent({
  initial,
  onOpenChange,
  onInstallStarted,
}: {
  initial: CatalogInstallTarget;
  onOpenChange: (open: boolean) => void;
  onInstallStarted?: (job: PluginInstallJob) => void;
}) {
  const { plugins } = useSdk();
  const queryClient = useQueryClient();
  const confirmsSource = !initial.source.startsWith("builtin:");
  const planQuery = useCatalogInstallPlan(
    confirmsSource
      ? { entryId: initial.entryId, marketplace: initial.marketplace }
      : null,
  );
  const plan = planQuery.data;

  const install = useMutation({
    meta: { showErrorToast: false },
    mutationFn: () =>
      plugins.catalog.startInstall({
        entryId: initial.entryId,
        marketplace: initial.marketplace,
        ...(confirmsSource && plan?.kind === "marketplace"
          ? { confirmedSource: plan.resolvedSource }
          : {}),
      }),
    onSuccess: (job) => {
      applyPluginInstallJob({ queryClient, job });
      onOpenChange(false);
      onInstallStarted?.(job);
    },
  });

  return (
    <CatalogInstallConfirmation
      initial={initial}
      onCancel={() => onOpenChange(false)}
      onInstall={() => install.mutate()}
      pending={install.isPending}
      installError={install.error}
      sourceDisclosure={
        confirmsSource ? (
          <MarketplaceSourceDisclosure
            plan={plan}
            pending={planQuery.isPending}
            error={planQuery.error}
            onRetry={() => void planQuery.refetch()}
          />
        ) : null
      }
      disabled={confirmsSource && plan === undefined}
    />
  );
}

export function CatalogInstallConfirmation({
  initial,
  onCancel,
  onInstall,
  pending,
  installError,
  sourceDisclosure,
  disabled,
}: {
  initial: CatalogInstallTarget;
  onCancel: () => void;
  onInstall: () => void;
  pending: boolean;
  installError: Error | null;
  sourceDisclosure: React.ReactNode;
  disabled: boolean;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Install ${initial.displayName}?`}</DialogTitle>
        <DialogDescription>
          {catalogInstallDescription(initial.source, initial.publisherLabel)}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <div className="space-y-1.5 rounded-md border border-border bg-muted/30 px-3 py-2">
          <div className="flex items-center gap-2.5">
            <CatalogEntryIcon entry={initial} className="size-6" />
            <span className="text-sm font-medium text-foreground">
              {initial.displayName}
            </span>
            <span className="ml-auto font-mono text-xs text-subtle-foreground">
              {initial.entryId}
            </span>
          </div>
          <p className="overflow-x-auto whitespace-nowrap font-mono text-2xs text-subtle-foreground">
            {initial.source}
          </p>
        </div>

        {sourceDisclosure}
        {installError ? (
          <p
            role="alert"
            className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-xs text-warning-text"
          >
            {pluginAdminErrorMessage(installError)}
          </p>
        ) : null}

        <FullTrustWarning />
      </div>
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={pending || disabled}
          aria-busy={pending}
          onClick={onInstall}
        >
          {pending ? <Icon name="Spinner" className="animate-spin" /> : null}
          {`Install ${initial.displayName}`}
        </Button>
      </DialogFooter>
    </>
  );
}
