import {
  isStandaloneBuiltinClearCommand,
  isStandaloneBuiltinCompactCommand,
  type Thread,
} from "@bb/domain";
import type {
  SendMessageRequest,
  SendMessageResponse,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { assertThreadCanCompact, attemptDispatch } from "./dispatch-attempt.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";
import { runWithTurnTrace } from "../system/turn-trace.js";
import { clearThreadContextOnRequest } from "./thread-context-clear.js";
import { assertProviderAcceptsPromptActions } from "../providers/provider-plan-command.js";
import { switchThreadProvider } from "./thread-provider-switch.js";

interface AcceptThreadSendRequestArgs {
  payload: SendMessageRequest;
  senderUserId: string | null;
  thread: Thread;
}

export async function acceptThreadSendRequest(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: AcceptThreadSendRequestArgs,
): Promise<SendMessageResponse> {
  const { providerId, ...withoutProvider } = args.payload;
  assertProviderAcceptsPromptActions(deps.providerRegistry, {
    input: args.payload.input,
    providerId: providerId ?? args.thread.providerId,
  });
  if (providerId !== undefined && providerId !== args.thread.providerId) {
    if (args.payload.compactFirst || args.payload.sendAt !== undefined) {
      throw new ApiError(
        400,
        "invalid_request",
        "providerId cannot be combined with compactFirst or sendAt",
      );
    }
    assertThreadHostAcceptsWork(deps.db, args.thread);
    const switched = await switchThreadProvider(deps, {
      thread: args.thread,
      request: {
        providerId,
        model: args.payload.model,
        reasoningLevel: args.payload.reasoningLevel,
      },
    });
    args = {
      ...args,
      thread: switched.thread,
      payload:
        switched.permissionMode !== null &&
        withoutProvider.permissionMode === undefined
          ? {
              ...withoutProvider,
              permissionMode: switched.permissionMode,
              ...(withoutProvider.executionInputSources !== undefined
                ? {
                    executionInputSources: {
                      ...withoutProvider.executionInputSources,
                      permissionMode: "explicit",
                    },
                  }
                : {}),
            }
          : withoutProvider,
    };
  } else {
    args = { ...args, payload: withoutProvider };
  }
  assertThreadHostAcceptsWork(deps.db, args.thread);
  const { compactFirst, ...request } = args.payload;
  if (isStandaloneBuiltinClearCommand(request.input)) {
    if (compactFirst) throwInvalidCompactFirst("cannot clear the context");
    await clearThreadContextOnRequest(deps, args.thread);
    return { ok: true, delivery: "sent", messageSequence: null };
  }

  if (compactFirst) {
    if (isStandaloneBuiltinCompactCommand(request.input)) {
      throwInvalidCompactFirst("needs a message to send after compacting");
    }
    if (request.sendAt !== undefined) {
      throwInvalidCompactFirst("cannot be scheduled with sendAt");
    }
    if (request.mode === "steer") {
      throwInvalidCompactFirst("cannot steer a turn");
    }
    assertThreadCanCompact(deps, args.thread);
  }
  const payload: SendMessageRequest = compactFirst
    ? { ...request, mode: "queue-if-active", compactFirst }
    : request;

  const outcome = await runWithTurnTrace(
    deps,
    { threadId: args.thread.id },
    () =>
      attemptDispatch(deps, {
        thread: args.thread,
        payload,
        source: { kind: "inline" },
        queuePayload: { kind: "inline" },
        pluginSubmission: payload.pluginSubmission ?? null,
        systemNotice: null,
        origin: payload.originPluginId === undefined ? null : "plugin",
        originPluginId: payload.originPluginId ?? null,
        senderUserId: args.senderUserId,
        startedOnBehalfOf: null,
        trigger: "user",
      }),
  );
  if (outcome.kind === "dispatched") {
    return {
      ok: true,
      delivery: "sent",
      messageSequence: outcome.messageSequence,
    };
  }
  return {
    ok: true,
    delivery: "queued",
    queuedMessage: outcome.entry,
  };
}

function throwInvalidCompactFirst(reason: string): never {
  throw new ApiError(400, "invalid_request", `compactFirst ${reason}`);
}
