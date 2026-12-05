import { ChevronRightIcon, ExternalLinkIcon, SearchIcon } from "~/lib/icons";
import { useEffect, useState } from "react";

import {
  decodeThirdPartyLicenseManifest,
  filterThirdPartyLicenseEntries,
  formatLicenseBundles,
  thirdPartyLicenseEntryKey,
  type ThirdPartyLicenseEntry,
  type ThirdPartyLicenseManifest,
} from "@bb-box/agents-shared/thirdPartyLicenses";

import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";

import { cn } from "../../lib/utils";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

type LicenseManifestState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly manifest: ThirdPartyLicenseManifest };

let licenseManifestPromise: Promise<ThirdPartyLicenseManifest> | undefined;

async function fetchLicenseManifest(): Promise<ThirdPartyLicenseManifest> {
  const signal = AbortSignal.timeout(30_000);
  try {
    const response = await fetch(
      `${import.meta.env.BASE_URL.replace(/\/$/, "")}/third-party-licenses.json`,
      { signal },
    );
    if (!response.ok) {
      throw new Error(
        `The license manifest request failed with status ${String(response.status)}.`,
      );
    }
    return decodeThirdPartyLicenseManifest((await response.json()) as unknown);
  } catch (error) {
    if (signal.aborted) {
      throw new Error("The license manifest took too long to load.", {
        cause: error,
      });
    }
    throw error;
  }
}

/** A license and where it ships, in words: "MIT in Web and Server". */
export function licenseLine(
  entry: Pick<ThirdPartyLicenseEntry, "license" | "bundles">,
): string {
  if (entry.bundles.length === 0) return entry.license;
  const where = new Intl.ListFormat("en", { type: "conjunction" }).format(
    entry.bundles.map((bundle) => formatLicenseBundles([bundle])),
  );
  return `${entry.license} in ${where}`;
}

function loadLicenseManifest(): Promise<ThirdPartyLicenseManifest> {
  licenseManifestPromise ??= fetchLicenseManifest().catch((error: unknown) => {
    licenseManifestPromise = undefined;
    throw error;
  });
  return licenseManifestPromise;
}

function LicenseNoticeRow({
  entry,
  open,
  onOpenChange,
}: {
  readonly entry: ThirdPartyLicenseEntry;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const noticeId = `license-${thirdPartyLicenseEntryKey(entry)}`;
  return (
    <article>
      <div className="flex min-h-10 items-center pe-2 hover:bg-accent">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? noticeId : undefined}
          onClick={() => onOpenChange(!open)}
          className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--focus-outline-color)"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
              open && "rotate-90",
            )}
          />
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <Text weight="medium" maxLines={1}>
              {entry.name}
            </Text>
            {entry.version ? (
              <Text type="code" size="sm" color="secondary">
                {entry.version}
              </Text>
            ) : null}
          </span>
          <Text type="supporting" maxLines={1} className="max-w-[42%] shrink-0">
            {licenseLine(entry)}
          </Text>
        </button>
        {entry.sourceUrl ? (
          <IconButton
            size="sm"
            variant="ghost"
            label={`View project source for ${entry.name}`}
            tooltip="Project source"
            href={entry.sourceUrl}
            target="_blank"
            rel="noreferrer noopener"
            icon={<ExternalLinkIcon aria-hidden className="size-3.5" />}
          />
        ) : null}
      </div>
      {open ? (
        <div id={noticeId} className="px-10 pt-1 pb-4">
          <pre className="max-w-[76ch] whitespace-pre-wrap break-words font-mono text-xs/5 text-muted-foreground">
            {entry.noticeText}
          </pre>
        </div>
      ) : null}
    </article>
  );
}

function LicenseCount({
  filteredCount,
  totalCount,
}: {
  filteredCount: number;
  totalCount: number;
}) {
  return (
    <Text type="supporting" hasTabularNumbers className="whitespace-nowrap">
      {filteredCount === totalCount
        ? `${String(totalCount)} notices`
        : `${String(filteredCount)} of ${String(totalCount)}`}
    </Text>
  );
}

function LicenseSearch({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange: (value: string) => void;
}) {
  return (
    <TextInput
      type="search"
      size="sm"
      label="Search open-source licenses"
      isLabelHidden
      startIcon={SearchIcon}
      width={192}
      value={query}
      onChange={onQueryChange}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || query.length === 0) return;
        event.preventDefault();
        onQueryChange("");
      }}
      placeholder="Search licenses"
    />
  );
}

function LicenseManifestError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="py-8">
      <EmptyState
        isCompact
        title="Open-source notices are unavailable"
        description={message}
        actions={<Button size="sm" label="Try again" onClick={onRetry} />}
      />
    </div>
  );
}

export function OpenSourceLicensesPanel() {
  const [state, setState] = useState<LicenseManifestState>({
    status: "loading",
  });
  const [query, setQuery] = useState("");
  const [openEntryKey, setOpenEntryKey] = useState<string | null>(null);
  const loading = state.status === "loading";

  useEffect(() => {
    if (!loading) return;
    let cancelled = false;
    void loadLicenseManifest().then(
      (manifest) => {
        if (!cancelled) setState({ status: "ready", manifest });
      },
      (error: unknown) => {
        if (cancelled) return;
        setState({
          status: "error",
          message:
            error instanceof Error
              ? error.message
              : "The license manifest could not load.",
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [loading]);

  const entries = state.status === "ready" ? state.manifest.entries : [];
  const filteredEntries = filterThirdPartyLicenseEntries(entries, query);
  const retry = () => setState({ status: "loading" });

  return (
    <SettingsPageContainer
      title="Open source licenses"
      description="Notices for the dependencies, assets, and optional tools Agents uses."
    >
      <SettingsSection
        title="Third-party notices"
        headerAction={
          state.status === "ready" ? (
            <>
              <LicenseCount
                filteredCount={filteredEntries.length}
                totalCount={entries.length}
              />
              <LicenseSearch query={query} onQueryChange={setQuery} />
            </>
          ) : null
        }
      >
        {state.status === "ready" ? (
          filteredEntries.length > 0 ? (
            filteredEntries.map((entry) => {
              const entryKey = thirdPartyLicenseEntryKey(entry);
              return (
                <LicenseNoticeRow
                  key={entryKey}
                  entry={entry}
                  open={openEntryKey === entryKey}
                  onOpenChange={(open) =>
                    setOpenEntryKey(open ? entryKey : null)
                  }
                />
              );
            })
          ) : (
            <div className="py-8">
              <EmptyState isCompact title="No licenses match that search." />
            </div>
          )
        ) : state.status === "error" ? (
          <LicenseManifestError message={state.message} onRetry={retry} />
        ) : (
          <div className="flex justify-center py-8">
            <Spinner label="Loading open-source notices…" />
          </div>
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
