import {
  defineDoc,
  defineTool,
  LiveDoc,
  type SubmissionId,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { foregroundScriptTask } from "./script-jobs.js";
import {
  AGENT_PROGRESS_ENTRY_KIND,
  DEFAULT_TOOL_PRESENTER,
  NOTICE_REQUEST_PREFIX,
  STEER_ENTRY_KIND,
} from "./translate.js";
import type { AgentTool } from "./tools.js";

const updates = defineDoc<{
  input: number;
  sent: { task: number; text: string }[];
}>({
  kind: "bb.agent-progress",
  scope: "conversation",
  version: 1,
  history: "latest",
  fork: "initial",
  initial: () => ({ input: -1, sent: [] }),
  checkpointWhen: () => true,
});
const parameters = obj({
  text: str({
    description:
      "A brief, concrete update for the person in this chat (1–1000 characters).",
  }),
});

async function lastAsked(tx: Tx, inputs: readonly SubmissionId[]) {
  for (const input of inputs.toReversed()) {
    const submission = await tx.submission(input);
    if (
      submission?.entry === undefined ||
      submission.requestId?.startsWith(NOTICE_REQUEST_PREFIX)
    )
      continue;
    const kind = (await tx.entry(submission.entry))?.kind;
    if (kind === "pi.user" || kind === STEER_ENTRY_KIND) return input;
  }
  return undefined;
}

export function progressTool(quietResponse?: string): AgentTool {
  return {
    tool: defineTool<typeof parameters>({
      name: "send_update",
      description:
        "Post a short message now without ending this turn: a few words on the work you're starting, or a finding that matters before you finish. Continue working and answer normally when done. Not for quick replies, narrating steps, scheduled tasks, or detached jobs.",
      parameters,
      replay: "safe",
      executionMode: "sequential",
      async execute({ text: raw }, api, context) {
        const text = raw.trim();
        if (!text || text.length > 1000 || text === quietResponse)
          throw new Error(
            "Send a meaningful update of at most 1000 characters.",
          );
        const result = await api.commit(async (tx) => {
          const id = api.conversationId;
          const live = await tx.doc(LiveDoc, id);
          const caller =
            api.caller === "model"
              ? api.taskId
              : await foregroundScriptTask(tx, api);
          if (
            live.run === undefined ||
            caller === undefined ||
            !live.tools?.some((t) => t.taskId === caller && t.status !== "done")
          )
            return "Not posted. Only a foreground call can send an update. Return the result instead.";
          const input = await lastAsked(tx, live.run.inputs);
          if (input === undefined)
            return "Not posted. No progress updates for quiet work. Return only the result.";
          const state = await tx.doc(updates, id);
          if (state.input !== input) {
            state.input = input;
            state.sent = [];
          }
          if (state.sent.some((u) => u.task === api.taskId || u.text === text))
            return;
          state.sent.push({ task: api.taskId, text });
          await tx.appendEntry(id, {
            kind: AGENT_PROGRESS_ENTRY_KIND,
            data: { text },
          });
        }, context);
        return {
          output: [
            {
              type: "text",
              text: result ?? "Update delivered. Continue the task.",
            },
          ],
        };
      },
    }) as ToolRegistration,
    presenter: DEFAULT_TOOL_PRESENTER,
  };
}
