import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  experimental_Icon as Icon,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Avatar } from "./avatar.js";
import { PLACEHOLDER_VALUE } from "./registry-text.js";
import type { rpcContract } from "./server.js";
import type { ServerPreview } from "./server-card.js";
import { ShowServerCard } from "./server-card-view.js";

type Contract = typeof rpcContract;
type Search = StandardSchemaV1InferOutput<
  Contract["registry.search"]["output"]
>;
type Entry = Search["entries"][number];
type Settings = StandardSchemaV1InferOutput<
  Contract["registry.settings"]["output"]
>;

export interface Prefill {
  url: string;
  name: string;
  headerName: string | null;
  from: string;
}

const SEARCH_PAUSE_MS = 400;
const NAME_MAX = 80;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hostOf(value: string): string {
  if (value.includes("{")) {
    return (value.split("://")[1] ?? value).split("/")[0] ?? value;
  }
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-1.5 text-sm text-foreground">
        <Icon
          name={open ? "ChevronDown" : "ChevronRight"}
          className="size-3.5 text-muted-foreground"
        />
        {title}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-3">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function displayName(entry: { name: string; title: string | null }): string {
  const name = entry.title ?? entry.name.split("/").pop() ?? entry.name;
  return name.length > NAME_MAX ? name.slice(0, NAME_MAX) : name;
}

export function fillPlaceholders(
  address: string,
  values: Record<string, string>,
): string | null {
  let filled = address;
  for (const match of address.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/gu)) {
    const value = values[match[1] ?? ""]?.trim() ?? "";
    if (!PLACEHOLDER_VALUE.test(value)) return null;
    filled = filled.split(match[0]).join(value);
  }
  return filled;
}

interface Row {
  key: string;
  name: string;
  title: string | null;
  description: string | null;
  version: string | null;
  address: string | null;
  placeholders: Entry["placeholders"];
  keyHeaders: string[];
  optionalKeyHeaders: string[];
  website: string | null;
  repository: string | null;
  deprecated: string | null;
  publisher: string | null;
  publishedBy: string | null;
  icon: string | null;
  label: string;
  from: string;
}

function rowOfEntry(entry: Entry, host: string): Row {
  return {
    key: entry.name,
    name: entry.name,
    title: entry.title,
    description: entry.description,
    version: entry.version,
    address: entry.address,
    placeholders: entry.placeholders,
    keyHeaders: entry.keyHeaders,
    optionalKeyHeaders: entry.optionalKeyHeaders,
    website: entry.website,
    repository: entry.repository,
    deprecated:
      entry.status === "deprecated"
        ? (entry.statusMessage ?? "Deprecated by its publisher.")
        : null,
    publisher: entry.publisher,
    publishedBy: null,
    icon: null,
    label: `Listed in ${host} — the publisher's description; bb has not checked the server.`,
    from: host,
  };
}

function rowOfCard(preview: ServerPreview, host: string): Row {
  const address = preview.remotes[0]?.url ?? null;
  return {
    key: `${preview.cardUrl}|${preview.name}`,
    name: preview.name,
    title: preview.title,
    description: preview.description,
    version: preview.version,
    address,
    placeholders: [],
    keyHeaders: preview.keyHeaders,
    optionalKeyHeaders: [],
    website: preview.website,
    repository: preview.repository,
    deprecated: null,
    publisher: null,
    publishedBy: preview.publishedBy,
    icon: preview.icon,
    label: `From ${host}'s AI catalog — the publisher's description; bb has not checked the server.`,
    from: `${host}'s AI catalog`,
  };
}

function Links({ row }: { row: Row }) {
  const links = [
    row.website === null ? null : { label: "Website", href: row.website },
    row.repository === null ? null : { label: "Source", href: row.repository },
  ].filter((link) => link !== null);
  if (links.length === 0) return null;
  return (
    <p className="flex flex-wrap gap-x-3 text-xs">
      {links.map((link) => (
        <a
          key={link.label}
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
        >
          {link.label}: {hostOf(link.href)}
        </a>
      ))}
    </p>
  );
}

function ListingRow({
  row,
  expanded,
  onToggle,
  onPick,
  loadDetail,
}: {
  row: Row;
  expanded: boolean;
  onToggle(): void;
  onPick(prefill: Prefill): void;
  loadDetail: ((name: string) => Promise<string | null>) | null;
}) {
  const id = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const [icon, setIcon] = useState<string | null>(row.icon);
  useEffect(() => {
    if (!expanded || loadDetail === null || icon !== null) return;
    let live = true;
    loadDetail(row.name).then(
      (found) => {
        if (live) setIcon(found);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [expanded, loadDetail, icon, row.name]);
  const filled =
    row.address === null ? null : fillPlaceholders(row.address, values);
  const shown = displayName(row);
  return (
    <li className="border-b border-border last:border-b-0">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full min-w-0 items-start gap-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {icon === null ? (
          <Avatar name={shown} />
        ) : (
          <img
            src={icon}
            alt=""
            className="size-8 shrink-0 rounded-md border border-border object-contain"
          />
        )}
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex flex-wrap items-center gap-x-1.5 text-sm font-medium text-foreground">
            <span className="min-w-0 truncate">{shown}</span>
            {row.version === null ? null : (
              <span className="text-xs font-normal text-muted-foreground">
                {row.version}
              </span>
            )}
            {row.deprecated === null ? null : (
              <span className="rounded border border-surface-destructive-border bg-surface-destructive px-1 text-2xs font-normal text-destructive-text">
                Deprecated
              </span>
            )}
          </span>
          <span className="block break-all font-mono text-xs text-muted-foreground">
            {row.name}
          </span>
          {row.description === null ? null : (
            <span className="line-clamp-2 block text-xs text-foreground">
              {row.description}
            </span>
          )}
          <span className="block text-xs text-muted-foreground">
            {row.address === null
              ? "Its card lists no address."
              : hostOf(row.address)}
            {row.keyHeaders.length === 0
              ? null
              : ` · asks for a key in ${row.keyHeaders.join(", ")}`}
            {row.optionalKeyHeaders.length === 0
              ? null
              : ` · optional key in ${row.optionalKeyHeaders.join(", ")}`}
          </span>
        </span>
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          className="mt-1 size-3.5 shrink-0 text-muted-foreground"
        />
      </button>
      {!expanded ? null : (
        <div className="flex flex-col gap-2.5 pb-3 pl-11">
          {row.deprecated === null ? null : (
            <p className="text-xs text-destructive-text">{row.deprecated}</p>
          )}
          {row.address === null ? null : (
            <p className="break-all font-mono text-xs text-foreground">
              {row.address}
            </p>
          )}
          <Links row={row} />
          {row.placeholders.length === 0 ? null : (
            <div className="space-y-2">
              <p className="text-xs text-foreground">
                Fill in the address before adding it.
              </p>
              {row.placeholders.map((placeholder, index) => (
                <div key={placeholder.name} className="space-y-1">
                  <Label htmlFor={`${id}-${index}`}>{placeholder.name}</Label>
                  <Input
                    id={`${id}-${index}`}
                    spellCheck={false}
                    autoCapitalize="none"
                    className="font-mono"
                    list={
                      placeholder.choices.length === 0
                        ? undefined
                        : `${id}-${index}-choices`
                    }
                    value={values[placeholder.name] ?? ""}
                    onChange={(event) =>
                      setValues((current) => ({
                        ...current,
                        [placeholder.name]: event.target.value,
                      }))
                    }
                  />
                  {placeholder.choices.length === 0 ? null : (
                    <datalist id={`${id}-${index}-choices`}>
                      {placeholder.choices.map((choice) => (
                        <option key={choice} value={choice} />
                      ))}
                    </datalist>
                  )}
                  {placeholder.description === null ? null : (
                    <p className="text-xs text-muted-foreground">
                      {placeholder.description}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {row.label}
            {row.publisher === null
              ? null
              : ` The registry checked that the publisher controls ${row.publisher}.`}
            {row.publishedBy === null
              ? null
              : ` Published by ${row.publishedBy}.`}
          </p>
          {row.address === null || row.placeholders.length > 0 ? null : (
            <ShowServerCard address={row.address} />
          )}
          {row.address === null ? null : (
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                disabled={filled === null}
                onClick={() => {
                  if (filled === null) return;
                  onPick({
                    url: filled,
                    name: shown,
                    headerName: row.keyHeaders[0] ?? null,
                    from: row.from,
                  });
                }}
              >
                Add…
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function RegistrySettings({
  settings,
  onSaved,
}: {
  settings: Settings;
  onSaved(settings: Settings): void;
}) {
  const rpc = useRpc<Contract>();
  const [address, setAddress] = useState(
    settings.official ? "" : settings.address,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (update: {
    address?: string | null;
    agentsCanSearch?: boolean;
  }): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await rpc.call("registry.setSettings", update));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="mcp-registry-address">Registry address</Label>
        <div className="flex gap-2">
          <Input
            id="mcp-registry-address"
            type="url"
            spellCheck={false}
            autoCapitalize="none"
            placeholder="https://registry.modelcontextprotocol.io"
            className="font-mono"
            value={address}
            disabled={busy}
            onChange={(event) => setAddress(event.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void save({ address: address.trim() === "" ? null : address })
            }
          >
            Save
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Any registry that serves the MCP registry API, over https. Leave it
          empty for the official registry.
        </p>
      </div>
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <Label htmlFor="mcp-registry-agents">
            Agents can search the registry
          </Label>
          <p className="text-xs text-muted-foreground">
            Lets agents look servers up by name. Adding one still needs your
            approval.
          </p>
        </div>
        <Switch
          id="mcp-registry-agents"
          checked={settings.agentsCanSearch}
          disabled={busy}
          onCheckedChange={(checked) => void save({ agentsCanSearch: checked })}
        />
      </div>
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function FromDomain({ onPick }: { onPick(prefill: Prefill): void }) {
  const rpc = useRpc<Contract>();
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<{ host: string; rows: Row[] } | null>(
    null,
  );
  const [open, setOpen] = useState<string | null>(null);
  const look = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const result = await rpc.call("registry.catalog", { domain });
      setFound({
        host: result.host,
        rows: result.servers.map((server) => rowOfCard(server, result.host)),
      });
    } catch (failure) {
      setFound(null);
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="From a domain" className="space-y-2">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void look();
        }}
      >
        <Input
          aria-label="Domain"
          spellCheck={false}
          autoCapitalize="none"
          placeholder="example.com"
          className="font-mono"
          value={domain}
          disabled={busy}
          onChange={(event) => setDomain(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={busy || domain.trim() === ""}
        >
          Look up
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">
        Reads the domain's AI catalog (/.well-known/ai-catalog.json).
      </p>
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      {found === null ? null : found.rows.length === 0 ? (
        <p className="text-xs text-muted-foreground" role="status">
          {found.host} lists no MCP servers.
        </p>
      ) : (
        <ul aria-label={`Servers in ${found.host}'s catalog`}>
          {found.rows.map((row) => (
            <ListingRow
              key={row.key}
              row={row}
              expanded={open === row.key}
              onToggle={() =>
                setOpen((current) => (current === row.key ? null : row.key))
              }
              onPick={onPick}
              loadDetail={null}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export function BrowseRegistry({ onPick }: { onPick(prefill: Prefill): void }) {
  const rpc = useRpc<Contract>();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<{
    host: string;
    rows: Row[];
    packageOnly: number;
    nextCursor: string | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const asked = useRef(0);

  useEffect(() => {
    let live = true;
    rpc.call("registry.settings", null).then(
      (loaded) => {
        if (live) setSettings(loaded);
      },
      (failure: unknown) => {
        if (live) setError(errorMessage(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [rpc]);

  const load = useCallback(
    async (text: string, cursor: string | null): Promise<void> => {
      const mine = ++asked.current;
      setBusy(true);
      setError(null);
      try {
        const result = await rpc.call("registry.search", {
          query: text,
          cursor,
        });
        if (mine !== asked.current) return;
        const rows = result.entries.map((entry) =>
          rowOfEntry(entry, result.host),
        );
        setPage((current) =>
          cursor === null || current === null
            ? {
                host: result.host,
                rows,
                packageOnly: result.packageOnly,
                nextCursor: result.nextCursor,
              }
            : {
                host: result.host,
                rows: [...current.rows, ...rows],
                packageOnly: current.packageOnly + result.packageOnly,
                nextCursor: result.nextCursor,
              },
        );
      } catch (failure) {
        if (mine !== asked.current) return;
        setError(errorMessage(failure));
      } finally {
        if (mine === asked.current) setBusy(false);
      }
    },
    [rpc],
  );

  const text = query.trim();
  const tooShort = text.length > 0 && text.length < 3;
  useEffect(() => {
    if (settings === null || tooShort) return;
    const timer = setTimeout(
      () => void load(text, null),
      text === "" ? 0 : SEARCH_PAUSE_MS,
    );
    return () => clearTimeout(timer);
  }, [settings, text, tooShort, revision, load]);

  const detail = async (name: string): Promise<string | null> =>
    (await rpc.call("registry.entry", { name })).icon;
  const host = settings?.host ?? page?.host ?? "the registry";

  return (
    <div className="flex flex-col gap-4">
      <div className="space-y-1.5">
        <Label htmlFor="mcp-registry-search">Search {host}</Label>
        <Input
          id="mcp-registry-search"
          type="search"
          spellCheck={false}
          autoCapitalize="none"
          placeholder="Part of a server's name, like github"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          {tooShort
            ? "Type at least three characters."
            : `Searches are sent to ${host}. Listings are the publishers' own descriptions; bb has not checked these servers.`}
        </p>
      </div>
      {error === null ? null : (
        <div
          className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-xs"
          role="alert"
        >
          <span className="text-destructive">{error}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setRevision((current) => current + 1)}
          >
            Try again
          </Button>
        </div>
      )}
      {page === null ? (
        busy ? (
          <p className="text-xs text-muted-foreground" role="status">
            Loading {host}…
          </p>
        ) : null
      ) : (
        <section aria-label={`Servers in ${page.host}`} className="space-y-2">
          {page.rows.length === 0 ? (
            <p className="text-xs text-muted-foreground" role="status">
              No remote servers match.
            </p>
          ) : (
            <ul>
              {page.rows.map((row) => (
                <ListingRow
                  key={row.key}
                  row={row}
                  expanded={open === row.key}
                  onToggle={() =>
                    setOpen((current) => (current === row.key ? null : row.key))
                  }
                  onPick={onPick}
                  loadDetail={detail}
                />
              ))}
            </ul>
          )}
          {page.packageOnly === 0 ? null : (
            <p className="text-xs text-muted-foreground">
              {page.packageOnly === 1
                ? "1 more runs as a command on a machine; not shown yet."
                : `${page.packageOnly} more run as a command on a machine; not shown yet.`}
            </p>
          )}
          {page.nextCursor === null ? null : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void load(text, page.nextCursor)}
            >
              {busy ? "Loading…" : "Show more"}
            </Button>
          )}
        </section>
      )}
      <Section title="From a domain">
        <FromDomain onPick={onPick} />
      </Section>
      {settings === null ? null : (
        <Section title="Registry settings">
          <RegistrySettings
            settings={settings}
            onSaved={(saved) => {
              setPage(null);
              setSettings(saved);
            }}
          />
        </Section>
      )}
    </div>
  );
}
