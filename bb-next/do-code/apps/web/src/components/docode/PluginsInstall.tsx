/**
 * Do Code's own: installing a plugin from Settings, Plugins. Two ways in:
 *
 * - From a file: the one `docode plugin pack <dir>` writes (its manifest, code, pages and
 *   skills in one JSON file). It is read here, what it would add and may do is shown from its
 *   manifest, and only then is it handed to the server (`PUT /installed/<id>`), which checks it
 *   again as it does any install.
 * - From the deployment's catalog (`DOCODE_PLUGIN_CATALOG`), where there is one: the list the
 *   operator chose, each installed by its id (`POST /installed/catalog/<id>`), the server
 *   fetching the bundle and checking it is the one listed.
 */
import { Button } from "@astryxdesign/core/Button";
import { ListItem } from "@astryxdesign/core/List";
import { useRef, useState, type ChangeEvent } from "react";

import { toastManager } from "~/toasts";
import { api, errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsSection,
} from "./DoCodeSettingsPage";
import { ConfirmDialog } from "./PluginsConfirmDialog";
import { manifestAdds, manifestMay, type PluginManifest } from "./PluginsManifest";

/** What `docode plugin pack` writes: `Bundle` in `plugins/installed/contract.ts`. */
export interface PluginBundle {
  readonly manifest: PluginManifest;
  readonly code?: string;
  readonly frames?: Readonly<Record<string, string>>;
  readonly skills?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** `CatalogEntry` in `plugins/installed/contract.ts`. */
interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly version: string | null;
  readonly publisher: string | null;
  readonly reviewed: boolean;
  readonly signed: boolean;
  readonly hash: string;
  readonly installed: boolean;
  readonly current: boolean;
}

type Installed = { readonly plugin: { readonly id: string }; readonly widened: string[] };

/** As large as the server takes a bundle from a catalog. */
const MAX_FILE_BYTES = 3 * 1024 * 1024;
const PLUGIN_ID = /^[a-z0-9][a-z0-9._-]*$/;

/** A packed plugin read from a file, or why it is not one. */
export function readBundle(text: string): PluginBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("That file is not JSON. Choose the file `docode plugin pack` wrote.");
  }
  const bundle = parsed as Partial<PluginBundle> | null;
  const manifest = bundle?.manifest as Partial<PluginManifest> | undefined;
  if (bundle === null || typeof bundle !== "object" || manifest === undefined) {
    throw new Error("That file has no manifest. Choose the file `docode plugin pack` wrote.");
  }
  if (typeof manifest.id !== "string" || !PLUGIN_ID.test(manifest.id)) {
    throw new Error("Its manifest has no id a plugin can have.");
  }
  if (bundle.code !== undefined && typeof bundle.code !== "string") {
    throw new Error("Its code is not one module of text.");
  }
  return bundle as PluginBundle;
}

/** A chosen file, read as a packed plugin. */
async function readFile(file: File): Promise<PluginBundle> {
  if (file.size > MAX_FILE_BYTES) throw new Error("That file is too large to be a plugin.");
  return readBundle(await file.text());
}

const installedToast = (name: string, widened: ReadonlyArray<string>) =>
  toastManager.add({
    type: "success",
    title: `Installed ${name}`,
    ...(widened.length === 0
      ? {}
      : { description: `New since the version it replaces: ${widened.join(", ")}.` }),
  });

const nameOf = (manifest: PluginManifest) => manifest.name ?? manifest.id;

/** "Install from file…": choose a packed plugin, see what it asks for, install it. */
export function InstallFromFile({
  workspaceId,
  installed,
  canInstall,
  reason,
  onInstalled,
  onError,
}: {
  readonly workspaceId: string;
  /** What is installed already, by id, to say that this replaces it. */
  readonly installed: ReadonlyMap<string, PluginManifest>;
  readonly canInstall: boolean;
  readonly reason: string | null;
  readonly onInstalled: () => Promise<void>;
  /** Why the file chosen is not a plugin, for the section to say; null once another is chosen. */
  readonly onError: (error: string | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<{ bundle: PluginBundle; file: string } | null>(null);
  const setError = onError;

  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // The same file chosen again is a change too.
    event.target.value = "";
    if (file === undefined) return;
    setError(null);
    readFile(file).then(
      (bundle) => setChosen({ bundle, file: file.name }),
      (cause: unknown) => setError(errorMessage(cause)),
    );
  };

  const bundle = chosen?.bundle;
  const manifest = bundle?.manifest;
  const before = manifest === undefined ? undefined : installed.get(manifest.id);
  return (
    <>
      <DisabledReason reason={reason}>
        <Button
          size="sm"
          label="Install from file…"
          isDisabled={!canInstall}
          data-install-from-file
          onClick={() => input.current?.click()}
        />
      </DisabledReason>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        className="hidden"
        data-install-file-input
        onChange={choose}
      />
      <ConfirmDialog
        open={chosen !== null}
        title={manifest === undefined ? "" : `Install ${nameOf(manifest)}?`}
        tone="default"
        action={before === undefined ? "Install" : "Replace"}
        description={
          manifest === undefined || bundle === undefined ? null : (
            <span className="block space-y-1.5" data-install-preview={manifest.id}>
              <span className="block">
                {manifest.version
                  ? `Version ${manifest.version}, from ${chosen?.file}.`
                  : `From ${chosen?.file}.`}
                {manifest.description ? ` ${manifest.description}` : ""}
              </span>
              <span className="block" data-install-adds>
                <span className="text-foreground">Adds:</span>{" "}
                {manifestAdds(manifest, {
                  skills: Object.keys(bundle.skills ?? {}),
                  frames: Object.keys(bundle.frames ?? {}),
                })}
              </span>
              <span className="block" data-install-may>
                <span className="text-foreground">May:</span> {manifestMay(manifest)}
              </span>
              <span className="block">
                {before === undefined
                  ? "It runs sandboxed and can do only what its manifest states."
                  : `It replaces the installed ${nameOf(before)}${before.version ? ` ${before.version}` : ""}.`}
              </span>
            </span>
          )
        }
        onConfirm={async () => {
          if (bundle === undefined) return;
          const answer = await api.put<Installed>(
            `/installed/${encodeURIComponent(bundle.manifest.id)}`,
            {
              workspaceId,
              manifest: bundle.manifest,
              ...(bundle.code === undefined ? {} : { code: bundle.code }),
              ...(bundle.frames === undefined ? {} : { frames: bundle.frames }),
              ...(bundle.skills === undefined ? {} : { skills: bundle.skills }),
            },
          );
          await onInstalled();
          installedToast(nameOf(bundle.manifest), answer.widened);
        }}
        onClose={() => setChosen(null)}
      />
    </>
  );
}

/** The deployment's catalog, where it has one: each plugin with Install, Update or Installed. */
export function PluginCatalog({
  workspaceId,
  canInstall,
  reason,
  version,
  onInstalled,
}: {
  readonly workspaceId: string;
  readonly canInstall: boolean;
  readonly reason: string | null;
  /** Changes when the installed list does, so that Installed and Update follow it. */
  readonly version: string;
  readonly onInstalled: () => Promise<void>;
}) {
  const catalog = useApiQuery(`installed-catalog:${workspaceId}:${version}`, (signal) =>
    api.get<{ name: string | null; plugins: CatalogEntry[] }>("/installed/catalog/list", {
      query: { workspaceId },
      signal,
    }),
  );
  const [installing, setInstalling] = useState<CatalogEntry | null>(null);
  // No catalog named: nothing to offer, and nothing said of it.
  if (catalog.data !== undefined && catalog.data.name === null) return null;
  const list = catalog.data?.plugins ?? [];
  const from = catalog.data?.name ?? "the catalog";

  return (
    <SettingsSection title={catalog.data?.name ? `From ${catalog.data.name}` : "Catalog"}>
      {catalog.data === undefined ? (
        catalog.error ? (
          <SettingsError>{catalog.error.message}</SettingsError>
        ) : (
          <SettingsEmptyRow>Loading the catalog</SettingsEmptyRow>
        )
      ) : list.length === 0 ? (
        <SettingsEmptyRow>The catalog offers no plugins.</SettingsEmptyRow>
      ) : (
        <SettingsList>
          {list.map((entry) => (
            <ListItem
              key={entry.id}
              data-catalog-plugin={entry.id}
              align="start"
              label={
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className="truncate font-medium">{entry.name}</span>
                  {entry.version ? (
                    <span className="text-xs text-muted-foreground">{entry.version}</span>
                  ) : null}
                </span>
              }
              description={
                <span className="flex flex-col gap-0.5">
                  {entry.description ? <span>{entry.description}</span> : null}
                  <span>
                    {[
                      entry.publisher ? `By ${entry.publisher}` : null,
                      entry.reviewed
                        ? "Reviewed by the catalog's keeper"
                        : "Not marked as reviewed",
                      entry.signed ? "signed" : null,
                    ]
                      .filter((part) => part !== null)
                      .join(" · ")}
                  </span>
                </span>
              }
              endContent={
                <DisabledReason reason={entry.installed && entry.current ? null : reason}>
                  <Button
                    size="sm"
                    label={`${entry.installed ? (entry.current ? "Installed" : "Update") : "Install"} ${entry.name}`}
                    isDisabled={!canInstall || (entry.installed && entry.current)}
                    onClick={() => setInstalling(entry)}
                  >
                    {entry.installed ? (entry.current ? "Installed" : "Update") : "Install"}
                  </Button>
                </DisabledReason>
              }
            />
          ))}
        </SettingsList>
      )}
      <ConfirmDialog
        open={installing !== null}
        title={
          installing === null
            ? ""
            : `${installing.installed ? "Update" : "Install"} ${installing.name}?`
        }
        tone="default"
        action={installing?.installed ? "Update" : "Install"}
        description={
          installing === null
            ? null
            : `From ${from}${installing.publisher ? `, by ${installing.publisher}` : ""}. ${
                installing.reviewed
                  ? "Its keeper says they reviewed it."
                  : "Its keeper does not say they reviewed it."
              } It runs sandboxed and can do only what its manifest states, which is listed under Installed plugins once it is in.`
        }
        onConfirm={async () => {
          if (installing === null) return;
          const answer = await api.post<Installed>(
            `/installed/catalog/${encodeURIComponent(installing.id)}`,
            { workspaceId },
          );
          await onInstalled();
          await catalog.reload();
          installedToast(installing.name, answer.widened);
        }}
        onClose={() => setInstalling(null)}
      />
    </SettingsSection>
  );
}
