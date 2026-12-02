import { createHash } from "node:crypto";
import { z } from "zod";
import * as contract from "../src/index.js";
import * as protocol from "../src/protocol.js";
import * as workspace from "../src/workspace.js";

export const WIRE_CONTRACT_BASELINE = {
  version: 289,
  hash: "d39782bcb121c5a8dc7e0b83fa572ee1e18451040c638d1cb433b2e8abdd6d35",
} as const;

export interface WireCommandEntryInput {
  type: string;
  transport: string;
  retryable: boolean;
  flushEventsBeforeResult: boolean | string;
  envLane: string | null;
  schema: z.ZodType;
  resultSchema: z.ZodType;
}

export interface WireContractSnapshotInput {
  commandRegistry: Record<string, WireCommandEntryInput>;
  settledCommandTypes: readonly string[];
  onlineRpcCommandTypes: readonly string[];
  exportedSchemas: Record<string, z.ZodType>;
  constants: Record<string, string | number | boolean>;
}

function schemaToCanonicalJson(schema: z.ZodType): unknown {
  return z.toJSONSchema(schema, {
    unrepresentable: "any",
    io: "input",
    override(ctx) {
      if (ctx.zodSchema._zod.def.type === "custom") {
        ctx.jsonSchema["x-zod-custom"] = true;
      }
    },
  });
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
    );
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      if (v !== undefined) {
        out[k] = canonicalize(v);
      }
    }
    return out;
  }
  return value;
}

function collectExportedSchemas(
  prefix: string,
  mod: Record<string, unknown>,
  target: Record<string, z.ZodType>,
): void {
  for (const [name, value] of Object.entries(mod)) {
    if (value instanceof z.ZodType) {
      target[`${prefix}${name}`] = value;
    }
  }
}

function collectSchemaMap(
  prefix: string,
  map: Record<string, z.ZodType>,
  target: Record<string, z.ZodType>,
): void {
  for (const [key, schema] of Object.entries(map)) {
    target[`${prefix}.${key}`] = schema;
  }
}

export function createDefaultWireContractInput(): WireContractSnapshotInput {
  const exportedSchemas: Record<string, z.ZodType> = {};
  collectExportedSchemas("", contract, exportedSchemas);
  collectExportedSchemas("workspace.", workspace, exportedSchemas);
  collectSchemaMap(
    "serverMoveCommandSchemas",
    contract.serverMoveCommandSchemas,
    exportedSchemas,
  );
  collectSchemaMap(
    "serverMoveResultSchemas",
    contract.serverMoveResultSchemas,
    exportedSchemas,
  );
  collectSchemaMap(
    "desktopBrowserCommandSchemas",
    contract.desktopBrowserCommandSchemas,
    exportedSchemas,
  );
  collectSchemaMap(
    "desktopBrowserResultSchemas",
    contract.desktopBrowserResultSchemas,
    exportedSchemas,
  );

  return {
    commandRegistry: { ...contract.hostDaemonCommandRegistry },
    settledCommandTypes: [...contract.HOST_DAEMON_SETTLED_COMMAND_TYPES],
    onlineRpcCommandTypes: [...contract.HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES],
    exportedSchemas,
    constants: {
      HOST_ARTIFACT_MAX_BYTES: protocol.HOST_ARTIFACT_MAX_BYTES,
      HOST_DAEMON_TERMINAL_EXIT_RETENTION_MS:
        protocol.HOST_DAEMON_TERMINAL_EXIT_RETENTION_MS,
      HOST_DAEMON_DESKTOP_BROKER_PROOF_PROTOCOL_VERSION:
        protocol.HOST_DAEMON_DESKTOP_BROKER_PROOF_PROTOCOL_VERSION,
      HOST_DAEMON_ENVIRONMENT_CLEANUP_INSPECTION_PROTOCOL_VERSION:
        protocol.HOST_DAEMON_ENVIRONMENT_CLEANUP_INSPECTION_PROTOCOL_VERSION,
      HOST_FILE_CHUNK_MAX_BYTES: contract.HOST_FILE_CHUNK_MAX_BYTES,
      HOST_FIND_GIT_REPOS_MAX_FOLDERS: contract.HOST_FIND_GIT_REPOS_MAX_FOLDERS,
      HOST_FIND_GIT_REPOS_MAX_DEPTH: contract.HOST_FIND_GIT_REPOS_MAX_DEPTH,
      HOST_FIND_GIT_REPOS_MAX_REPOS: contract.HOST_FIND_GIT_REPOS_MAX_REPOS,
      COMPETING_TURN_ERROR_CODE: contract.COMPETING_TURN_ERROR_CODE,
      STALE_TURN_ERROR_CODE: contract.STALE_TURN_ERROR_CODE,
      STEER_UNCONFIRMED_ERROR_CODE: contract.STEER_UNCONFIRMED_ERROR_CODE,
      TURN_START_UNCONFIRMED_ERROR_CODE:
        contract.TURN_START_UNCONFIRMED_ERROR_CODE,
      HOST_DAEMON_WS_RESUME_FROM_QUERY_PARAM:
        contract.HOST_DAEMON_WS_RESUME_FROM_QUERY_PARAM,
      HOST_DAEMON_WS_RESUME_REJECTED_CLOSE_CODE:
        contract.HOST_DAEMON_WS_RESUME_REJECTED_CLOSE_CODE,
      HOST_DAEMON_WS_SHUTDOWN_CLOSE_REASON:
        contract.HOST_DAEMON_WS_SHUTDOWN_CLOSE_REASON,
      SERVER_MOVED_ERROR_CODE: contract.SERVER_MOVED_ERROR_CODE,
      PATHS_EXIST_MAX_PATHS: contract.PATHS_EXIST_MAX_PATHS,
      WORKSPACE_OPEN_TARGET_ICON_DATA_URL_MAX_LENGTH:
        contract.WORKSPACE_OPEN_TARGET_ICON_DATA_URL_MAX_LENGTH,
    },
  };
}

export function computeWireContractHash(
  input: WireContractSnapshotInput = createDefaultWireContractInput(),
): string {
  const commandRegistrySnapshot: Record<string, unknown> = {};
  for (const [key, descriptor] of Object.entries(input.commandRegistry)) {
    commandRegistrySnapshot[key] = {
      type: descriptor.type,
      transport: descriptor.transport,
      retryable: descriptor.retryable,
      flushEventsBeforeResult: descriptor.flushEventsBeforeResult,
      envLane: descriptor.envLane,
      schema: schemaToCanonicalJson(descriptor.schema),
      resultSchema: schemaToCanonicalJson(descriptor.resultSchema),
    };
  }

  const exportedSchemasSnapshot: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(input.exportedSchemas)) {
    exportedSchemasSnapshot[name] = schemaToCanonicalJson(schema);
  }

  const snapshot = canonicalize({
    commandRegistry: commandRegistrySnapshot,
    settledCommandTypes: [...input.settledCommandTypes],
    onlineRpcCommandTypes: [...input.onlineRpcCommandTypes],
    exportedSchemas: exportedSchemasSnapshot,
    constants: input.constants,
  });

  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}
