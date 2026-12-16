import { z } from "zod";
import {
  createTerminalRequestSchema,
  terminalSessionSchema,
  terminalListResponseSchema,
  updateTerminalRequestSchema,
  terminalInputRequestSchema,
  terminalResizeRequestSchema,
  terminalOutputResponseSchema,
  closeTerminalRequestSchema,
  terminalOutputQuerySchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  Terminals,
  type TerminalSession,
  type TerminalOutput,
} from "@get-bb/plugin/terminals";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ServiceCaller } from "@bb/plugin-runtime";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const id = z.string().min(1);
const create = createTerminalRequestSchema.omit({ target: true });
const cwd = z.string().trim().min(1);
const thread = create.extend({ environmentId: id.optional() });
const host = create.extend({ cwd: cwd.nullable() });
const filter = z.strictObject({ cwd: cwd.optional() });
const close = closeTerminalRequestSchema.omit({ reason: true });
const query = z.strictObject({
  limitChunks: z.number().optional(),
  sinceSeq: z.number().optional(),
  tailBytes: z.number().optional(),
});
export function builtinTerminals(
  api: (caller: ServiceCaller) => PluginBbSdk["terminals"],
) {
  const session = async (
    pending: Promise<TerminalSession>,
    signal?: AbortSignal,
  ) => {
    const data = await pending;
    signal?.throwIfAborted();
    return terminalSessionSchema.parse(data) satisfies TerminalSession;
  };
  async function list(
    caller: ServiceCaller,
    scope: Parameters<PluginBbSdk["terminals"]["list"]>[0]["scope"],
    signal: AbortSignal,
  ) {
    const data = await api(caller).list({ scope, signal });
    signal.throwIfAborted();
    return terminalListResponseSchema.parse(data);
  }
  return builtinSource(describeService(Terminals), {
    async listForThread(caller, ...args) {
      const signal = takeReadSignal(caller, args, 1);
      const [threadId] = z.tuple([id]).parse(args);
      return list(caller, { kind: "thread", threadId }, signal);
    },
    async listForEnvironment(caller, ...args) {
      const signal = takeReadSignal(caller, args, 1);
      const [environmentId] = z.tuple([id]).parse(args);
      return list(caller, { kind: "environment", environmentId }, signal);
    },
    async listOnHost(caller, ...args) {
      const signal = takeReadSignal(caller, args, 2);
      const [hostId, input] = z.tuple([id, filter.optional()]).parse(args);
      return list(caller, { kind: "host_path", hostId, ...input }, signal);
    },
    async createForThread(caller, ...args) {
      const [threadId, { environmentId, ...input }] = z
        .tuple([id, thread])
        .parse(args);
      return session(
        api(caller).create({
          ...input,
          scope: { kind: "thread", threadId, environmentId },
        }),
      );
    },
    async createForEnvironment(caller, ...args) {
      const [environmentId, input] = z.tuple([id, create]).parse(args);
      return session(
        api(caller).create({
          ...input,
          scope: { kind: "environment", environmentId },
        }),
      );
    },
    async createOnHost(caller, ...args) {
      const [hostId, { cwd, ...input }] = z.tuple([id, host]).parse(args);
      return session(
        api(caller).create({
          ...input,
          scope: { kind: "host_path", hostId, cwd },
        }),
      );
    },
    async get(caller, ...args) {
      const signal = takeReadSignal(caller, args, 1);
      const [terminalId] = z.tuple([id]).parse(args);
      return session(api(caller).get({ terminalId, signal }), signal);
    },
    async rename(caller, ...args) {
      const [terminalId, title] = z
        .tuple([id, updateTerminalRequestSchema.shape.title])
        .parse(args);
      return session(api(caller).rename({ terminalId, title }));
    },
    async input(caller, ...args) {
      const [terminalId, input] = z
        .tuple([id, terminalInputRequestSchema])
        .parse(args);
      return session(api(caller).input({ terminalId, ...input }));
    },
    async resize(caller, ...args) {
      const [terminalId, input] = z
        .tuple([id, terminalResizeRequestSchema])
        .parse(args);
      return session(api(caller).resize({ terminalId, ...input }));
    },
    async output(caller, ...args) {
      const signal = takeReadSignal(caller, args, 2);
      const [terminalId, input] = z.tuple([id, query.optional()]).parse(args);
      const window = terminalOutputQuerySchema.parse(input ?? {});
      const output = await api(caller).output({
        terminalId,
        ...window,
        signal,
      });
      signal.throwIfAborted();
      return terminalOutputResponseSchema.parse(
        output,
      ) satisfies TerminalOutput;
    },
    async restart(caller, ...args) {
      const [terminalId] = z.tuple([id]).parse(args);
      return session(api(caller).restart({ terminalId }));
    },
    async close(caller, ...args) {
      const [terminalId, input] = z.tuple([id, close]).parse(args);
      return session(api(caller).close({ terminalId, ...input }));
    },
  });
}
