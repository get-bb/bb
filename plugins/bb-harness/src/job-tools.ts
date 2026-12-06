import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  arr,
  bool,
  int,
  nullable,
  obj,
  opt,
  str,
} from "@earendil-works/pi-schema";
import {
  JOB_OUTPUT_PAGE_BYTES,
  JOB_OUTPUT_PAGE_MAX_BYTES,
  JOB_OUTPUT_WAIT_MAX_MS,
  type JobSummary,
  type ScriptJobs,
} from "./script-jobs.js";
import type { AgentTool } from "./tools.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";

export const JOBS_LIST_TOOL_NAME = "jobs_list";
export const JOBS_OUTPUT_TOOL_NAME = "jobs_output";
export const JOBS_STOP_TOOL_NAME = "jobs_stop";

const summaryShape = {
  id: str(),
  description: nullable(str()),
  status: str(),
  started_at: str(),
  running_seconds: int(),
  output_bytes: int(),
  last_notice: nullable(str()),
};

type SummaryOut = {
  id: string;
  description: string | null;
  status: string;
  started_at: string;
  running_seconds: number;
  output_bytes: number;
  last_notice: string | null;
};

function summaryOut(job: JobSummary, now: number): SummaryOut {
  return {
    id: job.id,
    description: job.description,
    status: job.status,
    started_at: new Date(job.startedAt).toISOString(),
    running_seconds: Math.max(
      0,
      Math.round(((job.endedAt ?? now) - job.startedAt) / 1000),
    ),
    output_bytes: job.outputBytes,
    last_notice: job.lastNotice,
  };
}

function lineOf(job: SummaryOut): string {
  return `${job.id}${job.description === null ? "" : ` (${job.description})`}: ${job.status}, ${job.running_seconds}s, ${job.output_bytes} bytes of output${job.last_notice === null ? "" : `, last notify: ${job.last_notice}`}`;
}

export function noJobText(id: string): string {
  return `This thread has no background script ${id}. jobs_list shows the ones it has; one that ended long ago is no longer kept.`;
}

function inRange(
  name: string,
  value: number | undefined,
  fallback: number,
  most: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < 0 || value > most) {
    throw new Error(`${name} must be a whole number from 0 to ${most}`);
  }
  return value;
}

export function createJobTools(jobs: ScriptJobs): AgentTool[] {
  const listParameters = obj({});
  const list = defineTool<typeof listParameters>({
    name: JOBS_LIST_TOOL_NAME,
    description:
      "List this thread's background scripts: the ones still running and the last ones that ended, each with its id, description, status (running, succeeded, failed, timed_out, stopped or lost), how long it has run, how much it printed and the last thing it said with notify().",
    parameters: listParameters,
    replay: "safe",
    structuredOutputSchema: obj({ jobs: arr(obj(summaryShape)) }),
    execute: async (_input, api) => {
      const now = api.now();
      const found = (await jobs.list(api.conversationId)).map((job) =>
        summaryOut(job, now),
      );
      return {
        output: [
          {
            type: "text",
            text:
              found.length === 0
                ? "This thread has no background scripts."
                : found.map(lineOf).join("\n"),
          },
        ],
        structuredOutput: { jobs: found },
        details: { jobs: found },
      };
    },
  });

  const outputParameters = obj({
    id: str({ description: "The job's id, like j_12." }),
    offset: opt(
      int({
        description:
          "Byte to read from; 0 when absent. Pass the next_offset of the page before to read on.",
      }),
    ),
    max_bytes: opt(
      int({
        description: `The most bytes of output to return. Default ${JOB_OUTPUT_PAGE_BYTES}, at most ${JOB_OUTPUT_PAGE_MAX_BYTES}.`,
      }),
    ),
    wait_ms: opt(
      int({
        description: `Wait up to this long for output past offset, or for the script to end, before answering. Default 0, at most ${JOB_OUTPUT_WAIT_MAX_MS}.`,
      }),
    ),
  });
  const output = defineTool<typeof outputParameters>({
    name: JOBS_OUTPUT_TOOL_NAME,
    description:
      "Read what a background script printed (text(), console.log and notify(), in order), one page at a time by byte offset, and its result once it has ended. Nothing is remembered between calls: the page starts at the offset you give and next_offset says where the following one starts. more says whether output past this page exists now. result is null while the script runs; once it has ended it is the script's whole result, and reading it is how you collect it, so bb sends no message about that end.",
    parameters: outputParameters,
    replay: "safe",
    structuredOutputSchema: obj({
      ...summaryShape,
      output: str(),
      offset: int(),
      next_offset: int(),
      total_bytes: int(),
      more: bool(),
      dropped_bytes: int(),
      result: nullable(str()),
    }),
    execute: async (input, api, context) => {
      const found = await jobs.output(api.conversationId, input.id, {
        offset: inRange("offset", input.offset, 0, Number.MAX_SAFE_INTEGER),
        maxBytes: inRange(
          "max_bytes",
          input.max_bytes,
          JOB_OUTPUT_PAGE_BYTES,
          JOB_OUTPUT_PAGE_MAX_BYTES,
        ),
        waitMs: inRange("wait_ms", input.wait_ms, 0, JOB_OUTPUT_WAIT_MAX_MS),
        signal: context.abortSignal,
      });
      if (found === undefined) {
        throw new Error(noJobText(input.id));
      }
      const page = {
        ...summaryOut(found, api.now()),
        output: found.output,
        offset: found.offset,
        next_offset: found.nextOffset,
        total_bytes: found.outputBytes,
        more: found.more,
        dropped_bytes: found.droppedBytes,
        result: found.result,
      };
      const head = `${lineOf(page)}\nOutput from byte ${page.offset} to ${page.next_offset} of ${page.total_bytes}${page.more ? " (more follows)" : ""}${page.dropped_bytes > 0 ? `; ${page.dropped_bytes} bytes past the limit were not kept` : ""}:\n${page.output}`;
      return {
        output: [
          {
            type: "text",
            text:
              page.result === null
                ? head
                : `${head}${head.endsWith("\n") ? "" : "\n"}\nResult:\n${page.result}`,
          },
        ],
        structuredOutput: page,
        details: {
          id: page.id,
          status: page.status,
          offset: page.offset,
          next_offset: page.next_offset,
          total_bytes: page.total_bytes,
        },
      };
    },
  });

  const stopParameters = obj({
    id: str({ description: "The job's id, like j_12." }),
  });
  const stop = defineTool<typeof stopParameters>({
    name: JOBS_STOP_TOOL_NAME,
    description:
      "Stop a background script of this thread and the commands it is waiting for. What it already did is not undone. bb sends no message about a script you stopped. Stopping one that has already ended changes nothing and answers with how it ended.",
    parameters: stopParameters,
    replay: "safe",
    structuredOutputSchema: obj(summaryShape),
    execute: async (input, api) => {
      const found = await jobs.stop(api.conversationId, input.id);
      if (found === undefined) {
        throw new Error(noJobText(input.id));
      }
      const stopped = summaryOut(found, api.now());
      return {
        output: [{ type: "text", text: lineOf(stopped) }],
        structuredOutput: stopped,
        details: stopped,
      };
    },
  });

  return [list, output, stop].map((tool) => ({
    tool: tool as ToolRegistration,
    presenter: DEFAULT_TOOL_PRESENTER,
  }));
}
