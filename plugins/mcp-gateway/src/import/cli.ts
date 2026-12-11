import { cliCommand, PluginCliError } from "@get-bb/plugin-sdk";
import type { PluginCliContext, PluginCliResult } from "@get-bb/plugin-sdk";
import type { ImportApplied, ImportService } from "./contract.js";
import type { ImportMachines } from "./plugin.js";
import { commandLine } from "../stdio/spec.js";

function invalid(message: string): never {
  throw new PluginCliError(message, {
    code: "invalid_input",
    hint: "Run bb mcp-gateway import --help.",
  });
}

export interface ImportFromThread {
  (
    context: PluginCliContext,
    request: {
      place: { hostId: string; projectPath: string | null };
      keys: string[] | "all";
      home: string | undefined;
      thisThreadOnly: boolean;
      enabled: boolean;
      json: boolean;
    },
  ): Promise<PluginCliResult | null>;
}

export function importCommand(
  imports: ImportService,
  machines: () => Promise<ImportMachines>,
  invocationHost: (context: PluginCliContext) => Promise<string>,
  needsValues: (connection: string) => string[],
  fromThread?: ImportFromThread,
) {
  return cliCommand({
    summary:
      "List servers in your agents’ settings or copy selected definitions to bb",
    positionals: [
      {
        name: "keys",
        variadic: true,
        description: "More keys to copy with --apply",
      },
    ],
    options: {
      machine: {
        type: "string",
        description:
          "Machine name or id (defaults to the machine this bb command runs on)",
      },
      "project-path": {
        type: "string",
        description:
          "Also look in this absolute project directory on that machine",
      },
      apply: {
        type: "string",
        repeatable: true,
        description:
          "Copy this key from the scan (repeat or give additional keys)",
      },
      all: { type: "boolean", description: "Copy every importable definition" },
      home: {
        type: "string",
        description:
          "Connection home when copying: global (the default) or a project id; from a thread, project is the thread's project",
      },
      "this-thread-only": {
        type: "boolean",
        description:
          "Only from a thread: propose the copies for this thread only. The person can change it on the card",
      },
      off: { type: "boolean", description: "Add connections switched off" },
      "needs-values": {
        type: "string",
        description:
          "List the header names still missing from an imported connection (no scan)",
      },
      json: { type: "boolean", description: "Print JSON" },
    },
    constraints: [
      { kind: "at-most-one", options: ["apply", "all", "needs-values"] },
    ],
    async run(input, context) {
      const { machine, apply, all, home, off, json } = input.options;
      const rest = input.positionals.keys ?? [];
      if (rest.length && !apply?.length)
        invalid("Use --apply before the keys to copy.");
      const thisThreadOnly = input.options["this-thread-only"] === true;
      if (!apply?.length && !all && (home || off || thisThreadOnly))
        invalid(
          "--home, --off and --this-thread-only require --apply or --all.",
        );
      const reference = input.options["needs-values"];
      if (reference !== undefined) {
        if (
          machine !== undefined ||
          input.options["project-path"] !== undefined
        )
          invalid("--needs-values reads the saved connection, not a machine.");
        const names = needsValues(reference);
        return {
          exitCode: 0,
          stdout: json
            ? JSON.stringify(names)
            : names.length
              ? "Re-enter: " + names.join(", ")
              : "No missing headers.",
        };
      }
      const list = await machines();
      const matches = list.machines.filter(
        (m) => m.name.toLowerCase() === machine?.toLowerCase(),
      );
      const hostId =
        machine === undefined
          ? await invocationHost(context).catch((error: unknown) =>
              invalid(error instanceof Error ? error.message : String(error)),
            )
          : (list.machines.find((m) => m.id === machine)?.id ??
            (matches.length === 1 ? matches[0]?.id : null));
      if (!hostId) invalid("No unique machine matches; pass its id.");
      if (
        !list.machines.some((m) => m.id === hostId && m.status === "connected")
      )
        invalid("The selected machine is offline.");
      const scope = {
        hostId,
        projectPath: input.options["project-path"] ?? null,
      };
      if ((apply?.length || all) && fromThread !== undefined) {
        const routed = await fromThread(context, {
          place: scope,
          keys: all ? "all" : [...new Set([...(apply ?? []), ...rest])],
          home,
          thisThreadOnly,
          enabled: !off,
          json: json === true,
        });
        if (routed !== null) return routed;
      }
      if (thisThreadOnly)
        invalid("--this-thread-only needs a thread to propose the import in.");
      const scan = !apply?.length ? await imports.scan(scope) : null;
      if (scan && !all) {
        const lines = [
          `Found on ${scan.hostName}`,
          ...scan.found.map((e) =>
            [
              e.key,
              e.name,
              e.agent,
              e.url ??
                (e.command === null
                  ? null
                  : commandLine({ command: e.command, args: e.args })),
              e.reason,
              e.importable && e.needsValues.length
                ? "Re-enter: " + e.needsValues.join(", ")
                : null,
              e.importable && e.transport === "stdio"
                ? "Asks before it runs"
                : null,
            ]
              .filter(Boolean)
              .join("  "),
          ),
          ...scan.unreadable.map((e) => e.path + ": " + e.error),
        ];
        if (!scan.found.length) lines.push("No server definitions found.");
        return {
          exitCode: 0,
          stdout: json ? JSON.stringify(scan, null, 2) : lines.join("\n"),
        };
      }
      const keys = scan
        ? scan.found.filter((e) => e.importable).map((e) => e.key)
        : [...new Set([...(apply ?? []), ...rest])];
      const result: ImportApplied = { added: [], skipped: [] };
      for (let offset = 0; offset < keys.length; offset += 50) {
        const batch = await imports.apply(
          {
            ...scope,
            keys: keys.slice(offset, offset + 50),
            homeProjectId: home === "global" ? null : (home ?? null),
            enabled: !off,
          },
          { createdBy: "user" },
        );
        result.added.push(...batch.added);
        result.skipped.push(...batch.skipped);
      }
      return {
        exitCode: 0,
        stdout: json
          ? JSON.stringify(result, null, 2)
          : [
              `Imported ${result.added.length}.`,
              ...result.added.map(
                (e) =>
                  e.connection.slug +
                  (e.needsValues.length
                    ? ": re-enter " + e.needsValues.join(", ")
                    : ""),
              ),
              ...result.skipped.map((e) => e.key + ": " + e.reason),
            ].join("\n"),
      };
    },
  });
}
