import type {
  AiServiceSelection,
  AiServiceSelections,
  AiServiceStatus,
  AiTask,
} from "@bb/domain";

export interface Model {
  readonly id: string;
  readonly displayName: string;
  readonly pluginId: string;
  readonly complete:
    | ((prompt: string, options: { signal: AbortSignal }) => Promise<string>)
    | null;
  readonly transcribe:
    | ((
        file: File,
        options: { signal: AbortSignal; hint: string | null },
      ) => Promise<string>)
    | null;
}

interface Key {
  pluginId: string;
  serviceId: string;
}

export interface AiHost {
  models: {
    list(): Model[];
    get(key: Key): Model | null;
    lifetime(service: Model): AbortSignal | undefined;
    status(key: Key): Promise<AiServiceStatus>;
    peekStatus(key: Key): AiServiceStatus | null;
  };
  selections(): AiServiceSelections;
  save(task: AiTask, selection: AiServiceSelection): void;
  invalid(message: string): Error;
  logger: {
    warn(fields: object, message: string): void;
    info(fields: object, message: string): void;
  };
  errorFields(error: unknown): object;
}

export function aiServiceTasks(service: Model): AiTask[] {
  return [
    ...(service.complete === null
      ? []
      : (["thread-title", "commit-message"] as const)),
    ...(service.transcribe === null ? [] : (["voice"] as const)),
  ];
}

export function aiServiceSupportsTask(service: Model, task: AiTask): boolean {
  return task === "voice"
    ? service.transcribe !== null
    : service.complete !== null;
}

export function aiServiceKey(service: Model): Key {
  return { pluginId: service.pluginId, serviceId: service.id };
}
