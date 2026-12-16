import { promptInputSchema, type AiTextTask } from "@bb/domain";
import type { TestAiServiceResponse } from "@bb/server-contract";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { buildThreadTitlePrompt } from "../threads/title-generation.js";
import { runTextAiTask } from "./ai-tasks.js";
import {
  buildCommitMessagePrompt,
  sanitizeGeneratedCommitMessage,
} from "./commit-message.js";
import { sanitizeGeneratedTitle } from "../threads/title-generation.js";

export {
  buildAiServicesView,
  updateAiServiceSelection,
} from "./ai-selection.js";

type AiServicesViewDeps = Pick<
  LoggedWorkSessionDeps,
  "aiServices" | "config" | "db" | "hub" | "logger"
>;

const SAMPLE_TITLE_INPUT = [
  promptInputSchema.parse({
    type: "text",
    text: "The settings page needs a dark mode toggle, and it should remember each user's choice across devices.",
  }),
];

const SAMPLE_COMMIT = {
  diffDescription: "the working tree",
  shortstat: " 2 files changed, 38 insertions(+), 4 deletions(-)",
  files: "M\tsrc/settings/theme.ts\nA\tsrc/settings/DarkModeToggle.tsx",
  patch: [
    "diff --git a/src/settings/theme.ts b/src/settings/theme.ts",
    "-export const defaultTheme = 'light';",
    "+export const defaultTheme = readStoredTheme() ?? 'light';",
    "diff --git a/src/settings/DarkModeToggle.tsx b/src/settings/DarkModeToggle.tsx",
    "+export function DarkModeToggle() {",
    "+  const [theme, setTheme] = useStoredTheme();",
    "+  return <Switch checked={theme === 'dark'} onChange={toggle(setTheme)} />;",
    "+}",
  ].join("\n"),
};

function sampleFor(task: AiTextTask): {
  prompt: string;
  sanitize: (value: string) => string | null;
} {
  if (task === "commit-message") {
    return {
      prompt: buildCommitMessagePrompt(SAMPLE_COMMIT),
      sanitize: sanitizeGeneratedCommitMessage,
    };
  }
  const prompt = buildThreadTitlePrompt(SAMPLE_TITLE_INPUT);
  if (prompt === null) {
    throw new Error("The sample title prompt is empty");
  }
  return { prompt, sanitize: sanitizeGeneratedTitle };
}

export async function testAiService(
  deps: AiServicesViewDeps,
  args: { task: AiTextTask; signal: AbortSignal },
): Promise<TestAiServiceResponse> {
  const sample = sampleFor(args.task);
  const outcome = await runTextAiTask(deps, {
    task: args.task,
    label: "AI service test",
    prompt: sample.prompt,
    signal: args.signal,
  });
  if (!outcome.ok) {
    return {
      ok: false,
      message: outcome.message,
      durationMs: outcome.durationMs,
    };
  }
  const text = sample.sanitize(outcome.value);
  if (text === null) {
    return {
      ok: false,
      message: `${outcome.service.displayName} returned an empty reply`,
      durationMs: outcome.durationMs,
    };
  }
  return {
    ok: true,
    pluginId: outcome.service.pluginId,
    serviceId: outcome.service.id,
    displayName: outcome.service.displayName,
    text,
    durationMs: outcome.durationMs,
  };
}
