import {
  AI_TASKS,
  aiServiceSelectionSchema,
  defaultAiServiceSelections,
  type AiServiceSelections,
  type AiTextTask,
} from "@bb/domain";
import { renderTemplate } from "@bb/templates";
import type { Client } from "@get-bb/plugin";
import type { AiServices } from "@get-bb/plugin/experimental";
import { HttpError } from "@get-bb/plugin/server";
import {
  aiServiceKey,
  aiServiceSupportsTask,
  aiServiceTasks,
  createAiServiceRegistry,
} from "./registry.js";
import { cleanGeneratedLine } from "./reply.js";
import {
  isAiTaskAvailable,
  orderedAiServices,
  runAiTask,
  type AiTaskEnv,
} from "./tasks.js";

type Api = Client<typeof AiServices>;
type CompleteInput = Parameters<Api["complete"]>[0];
type Reply = Awaited<ReturnType<Api["complete"]>>;

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const SAMPLES: Readonly<Record<AiTextTask, () => string>> = {
  "thread-title": () =>
    renderTemplate("generateThreadMetadata", {
      cleanedPrompt:
        "The settings page needs a dark mode toggle, and it should remember each user's choice across devices.",
    }),
  "commit-message": () =>
    renderTemplate("generateCommitMessage", {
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
    }),
};

export function parseSelections(stored: unknown): AiServiceSelections {
  const selections = { ...defaultAiServiceSelections };
  if (typeof stored !== "object" || stored === null) return selections;
  for (const task of AI_TASKS) {
    const parsed = aiServiceSelectionSchema.safeParse(
      Reflect.get(stored, task),
    );
    if (parsed.success) selections[task] = parsed.data;
  }
  return selections;
}

function httpError(status: number, code: string, message: string) {
  return new HttpError({ status, code, message, body: { code, message } });
}

export interface AiServicesEnv {
  readonly log: AiTaskEnv["log"];
  readonly stored: unknown;
  save(selections: AiServiceSelections): Promise<void>;
  changed(): void;
  now?(): number;
  readonly timeoutMs?: number;
}

export function createAiServices(
  env: AiServicesEnv,
): (caller: { readonly plugin: string; readonly signal: AbortSignal }) => Api {
  let selections = parseSelections(env.stored);
  const registry = createAiServiceRegistry({
    onStatusChange: env.changed,
    ...(env.now ? { now: env.now } : {}),
  });
  const tasks: AiTaskEnv = {
    registry,
    selections: () => selections,
    log: env.log,
  };
  const timeout =
    env.timeoutMs === undefined ? {} : { timeoutMs: env.timeoutMs };

  async function list(): ReturnType<Api["list"]> {
    const services = orderedAiServices(registry);
    const statuses = await Promise.all(
      services.map((service) => registry.status(aiServiceKey(service))),
    );
    return {
      selections,
      services: services.map((service, index) => ({
        id: service.id,
        displayName: service.displayName,
        pluginId: service.pluginId,
        tasks: aiServiceTasks(service),
        automaticRank: index,
        status: statuses[index]!,
      })),
    };
  }

  const select: Api["select"] = async ({ task, selection }) => {
    if (selection.mode === "service") {
      const service = registry.get(selection);
      if (service === null)
        throw httpError(
          400,
          "invalid_request",
          `No loaded plugin "${selection.pluginId}" serves AI service "${selection.serviceId}"`,
        );
      if (!aiServiceSupportsTask(service, task))
        throw httpError(
          400,
          "invalid_request",
          `AI service "${service.id}" does not handle ${task}`,
        );
    }
    selections = { ...selections, [task]: selection };
    await env.save(selections);
    env.changed();
    return list();
  };

  async function complete(
    { task, prompt, label = "AI request", log }: CompleteInput,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<Reply> {
    const outcome = await runAiTask(tasks, {
      task,
      label,
      ...timeout,
      ...(log === undefined ? {} : { log }),
      ...(signal === undefined ? {} : { signal }),
      call: async (service, signal) => service.complete!(prompt, { signal }),
      accept: (raw) =>
        typeof raw === "string" ? cleanGeneratedLine(raw) : null,
    });
    if (!outcome.ok) return outcome;
    const { service, value, durationMs } = outcome;
    return {
      ok: true,
      text: value,
      service: { ...aiServiceKey(service), displayName: service.displayName },
      durationMs,
    };
  }

  const test: Api["test"] = async ({ task }) => {
    const reply = await complete({
      task,
      prompt: SAMPLES[task](),
      label: "AI service test",
    });
    if (!reply.ok)
      return {
        ok: false,
        message: reply.message,
        durationMs: reply.durationMs,
      };
    const { text, service, durationMs } = reply;
    return { ok: true, ...service, text, durationMs };
  };

  const transcribe: Api["transcribe"] = async ({ file, prompt, signal }) => {
    if (file.size === 0)
      throw httpError(400, "invalid_request", "Audio file must not be empty");
    if (file.size > MAX_AUDIO_BYTES)
      throw httpError(400, "invalid_request", "Audio file exceeds 25MB limit");
    const audio =
      file instanceof File
        ? file
        : new File([file], "audio", { type: file.type });
    const hint = prompt?.trim() || null;
    const outcome = await runAiTask(tasks, {
      task: "voice",
      label: "Voice transcription",
      ...timeout,
      ...(signal === undefined ? {} : { signal }),
      call: async (service, signal) =>
        service.transcribe!(audio, { signal, hint }),
      accept: (raw) => (typeof raw === "string" ? raw.trim() : null),
    });
    if (outcome.ok) return { text: outcome.value };
    switch (outcome.reason) {
      case "off":
      case "unavailable":
        throw httpError(501, "not_configured", outcome.message);
      case "timeout":
        throw httpError(
          504,
          "transcription_timeout",
          "Voice transcription timed out",
        );
      case "failed":
        throw httpError(502, "provider_rpc_error", outcome.message);
      case "cancelled":
        throw httpError(400, "cancelled", "Voice transcription was cancelled");
    }
  };

  return ({ plugin, signal: lifetime }) => ({
    list,
    select,
    test,
    transcribe,
    complete,
    available: (task) => isAiTaskAvailable(tasks, task),
    register(declaration) {
      lifetime.throwIfAborted();
      const registration = registry.register(plugin, declaration);
      const dispose = () => {
        lifetime.removeEventListener("abort", dispose);
        registration.dispose();
      };
      lifetime.addEventListener("abort", dispose, { once: true });
      return { dispose };
    },
  });
}
