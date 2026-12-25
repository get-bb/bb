import { HttpError } from "@get-bb/plugin/server";
import type { Client, Files, Hosts, StorageApi, System } from "@get-bb/plugin";
import { z } from "zod";
import type { ConnectionStore } from "../connections.js";
import type { ConnectionService } from "../service.js";
import { importMachineSchema } from "./contract.js";
import type { ImportMachines } from "./contract.js";
import { createImportService } from "./service.js";

export const IMPORT_MIGRATIONS = [
  `CREATE TABLE import_header_names (
    connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
    names TEXT NOT NULL
  ) STRICT`,
  "CREATE INDEX connections_by_url ON connections(url)",
];

export function setUpImport(
  bb: {
    files: Client<typeof Files>;
    hosts: Client<typeof Hosts>;
    system: Client<typeof System>;
  },
  db: ReturnType<StorageApi["sqlite"]>,
  store: ConnectionStore,
  service: ConnectionService,
  changed: () => void,
) {
  const byUrl = db.prepare(
    "SELECT slug FROM connections WHERE url IN (?, ?, ?) LIMIT 1",
  );
  const imports = createImportService({
    async host(hostId) {
      const [host, listing] = await Promise.all([
        bb.hosts.get(hostId),
        bb.hosts.directory(hostId),
      ]);
      return { name: host.name, home: listing.directory };
    },
    async read({ hostId, ...args }) {
      try {
        return z
          .object({ content: z.string(), contentEncoding: z.literal("utf8") })
          .parse(await bb.files.onHost(hostId).read(args)).content;
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) return null;
        throw error;
      }
    },
    existing(url) {
      const address = new URL(url);
      const row = byUrl.get(
        url,
        address.href,
        address.href === address.origin + "/" ? address.origin : address.href,
      );
      return row === undefined
        ? null
        : z.object({ slug: z.string() }).parse(row).slug;
    },
    add(input, origin, names) {
      const id = db.transaction(() => {
        const connection = store.add(input, origin);
        if (names.length)
          db.prepare(
            "INSERT INTO import_header_names (connection_id, names) VALUES (?, ?)",
          ).run(connection.id, JSON.stringify(names));
        return connection.id;
      })();
      changed();
      return service.get(id);
    },
    async addCommand(input, origin) {
      const review = await service.reviewCommand({
        hostId: input.hostId,
        command: input.command,
        args: input.args,
        cwd: input.cwd,
        env: input.env,
      });
      const { connection } = await service.addCommand(
        {
          name: input.name,
          command: review.spec,
          homeProjectId: input.homeProjectId,
          enabled: input.enabled,
        },
        null,
        origin,
      );
      return connection;
    },
  });
  const machines = async (): Promise<ImportMachines> => {
    const [list, config] = await Promise.all([
      bb.hosts.list(),
      bb.system.config(),
    ]);
    const entries = z.array(importMachineSchema).parse(list);
    const online = entries.filter((m) => m.status === "connected");
    return {
      machines: entries,
      defaultId:
        (online.find((m) => m.id === config.primaryHostId) ?? online[0])?.id ??
        null,
    };
  };
  function needsValues(reference: string): string[] {
    const connection = service.get(reference);
    if (connection.launch !== null) return connection.launch.missingValues;
    const row = db
      .prepare("SELECT names FROM import_header_names WHERE connection_id = ?")
      .get(connection.id);
    if (row === undefined) return [];
    const names = z
      .array(z.string())
      .parse(JSON.parse(z.object({ names: z.string() }).parse(row).names));
    const stored = new Set(
      connection.headerNames.map((name) => name.toLowerCase()),
    );
    return names.filter((name) => !stored.has(name.toLowerCase()));
  }
  return { imports, machines, needsValues };
}
