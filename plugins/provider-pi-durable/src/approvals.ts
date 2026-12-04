import {
  defineExtension,
  defineSignal,
  hook,
  ToolTask,
  type ConversationId,
  type Extension,
  type TaskId,
} from "@earendil-works/pi-durable";
import { bool, obj } from "@earendil-works/pi-schema";
import type { Machines, PermissionMode } from "./machines.js";

export const ApprovalSignal = defineSignal({
  name: "bb.approval",
  version: 1,
  schema: obj({ allow: bool() }),
});

export const DECLINED_TEXT = "The user declined to let this command run.";

const MODE_RANK: Record<PermissionMode, number> = {
  "accept-edits": 0,
  auto: 1,
  full: 2,
};
const TOOLS_THAT_ASK: ReadonlySet<string> = new Set(["bash"]);
const MODE_WHEN_UNKNOWN: PermissionMode = "accept-edits";

export interface ApprovalQuestion {
  callId: string;
  command: string;
  cwd: string | null;
  machineName: string;
}

export interface ApprovalGateArgs {
  machines: Machines;
  threadOf: (conversationId: ConversationId) => Promise<string | undefined>;
  permissionModeOf: (threadId: string) => PermissionMode | undefined;
  ask: (threadId: string, question: ApprovalQuestion) => Promise<boolean>;
  answer: (
    threadId: string,
    taskId: TaskId,
    callId: string,
    allow: boolean,
  ) => Promise<void>;
  abandoned: () => boolean;
  log: (message: string, detail?: unknown) => void;
}

export function effectivePermissionMode(
  threadMode: PermissionMode | undefined,
  machineCeiling: PermissionMode,
): PermissionMode {
  const mode = threadMode ?? MODE_WHEN_UNKNOWN;
  return MODE_RANK[mode] <= MODE_RANK[machineCeiling] ? mode : machineCeiling;
}

export function createApprovalGate(args: ApprovalGateArgs): Extension {
  const asking = new Set<string>();

  function ask(
    threadId: string,
    taskId: TaskId,
    question: ApprovalQuestion,
  ): void {
    const pending = `${threadId}\0${question.callId}`;
    if (asking.has(pending)) {
      return;
    }
    asking.add(pending);
    void (async () => {
      let allow: boolean;
      try {
        allow = await args.ask(threadId, question);
      } catch (error) {
        if (args.abandoned()) {
          return;
        }
        args.log(
          `the approval of a command in thread ${threadId} got no answer`,
          error,
        );
        allow = false;
      }
      await args.answer(threadId, taskId, question.callId, allow);
    })()
      .catch((error: unknown) => {
        args.log(
          `the answer to an approval in thread ${threadId} was not delivered`,
          error,
        );
      })
      .finally(() => {
        asking.delete(pending);
      });
  }

  return defineExtension({
    name: "bb.approvals",
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          if (!TOOLS_THAT_ASK.has(call.name)) {
            return undefined;
          }
          const input = call.arguments as Record<string, unknown>;
          const machine =
            typeof input.machine === "string"
              ? await args.machines.resolve(input.machine).catch(() => null)
              : null;
          if (machine === null) {
            return undefined;
          }
          const threadId = await args.threadOf(api.conversationId);
          if (threadId === undefined) {
            return {
              block: "This conversation belongs to no bb thread any more.",
            };
          }
          const mode = effectivePermissionMode(
            args.permissionModeOf(threadId),
            machine.permissionCeiling,
          );
          if (mode === "full") {
            return undefined;
          }
          const state = await api.readSignal(ApprovalSignal, call.id, context);
          if (state?.kind === "value") {
            return state.value.allow ? undefined : { block: DECLINED_TEXT };
          }
          if (state?.kind === "expired") {
            return { block: DECLINED_TEXT };
          }
          ask(threadId, api.taskId, {
            callId: call.id,
            command: typeof input.command === "string" ? input.command : "",
            cwd: typeof input.cwd === "string" ? input.cwd : null,
            machineName: machine.name,
          });
          return { sleep: { signals: [ApprovalSignal.key(call.id)] } };
        },
      }),
    ],
  });
}
