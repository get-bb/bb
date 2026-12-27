import {
  aiServiceStatusSchema,
  type AiServiceStatus,
  type AiTask,
} from "@bb/domain";
import type { AiServices } from "@get-bb/plugin/experimental";
import type { Client } from "@get-bb/plugin";

const STATUS_TTL_MS = 10_000;
const STATUS_TIMEOUT_MS = 2_000;
const NOT_RESPONDING: AiServiceStatus = {
  ready: false,
  message: "Not responding",
};

export type AiServiceDeclaration = Parameters<
  Client<typeof AiServices>["register"]
>[0];
export interface AiServiceRegistration extends AiServiceDeclaration {
  readonly pluginId: string;
}

function checkDeclaration(declaration: AiServiceDeclaration) {
  const { id, displayName, complete, transcribe, status } = declaration;
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/u.test(id))
    throw new Error(
      `invalid AI service id ${JSON.stringify(id)} — use 2-64 lowercase letters, digits, and "-", starting with a letter or digit`,
    );
  if (id === "automatic" || id === "off")
    throw new Error(
      `AI service id "${id}" is reserved: bb uses "automatic" and "off" as selection modes. Choose another id.`,
    );
  const name = displayName.trim();
  if (!name || name.length > 64)
    throw new Error(`AI service "${id}" displayName must be 1-64 characters`);
  if (!complete && !transcribe)
    throw new Error(
      `AI service "${id}" must declare complete, transcribe, or both`,
    );
  return { id, displayName: name, complete, transcribe, status };
}

export interface AiServiceKey {
  pluginId: string;
  serviceId: string;
}

interface CachedStatus {
  status: AiServiceStatus;
  checkedAt: number;
}

export interface AiServiceRegistry {
  register(
    pluginId: string,
    declaration: AiServiceDeclaration,
  ): { dispose(): void };
  get(key: AiServiceKey): AiServiceRegistration | null;
  list(): AiServiceRegistration[];
  peekStatus(key: AiServiceKey): AiServiceStatus | null;
  status(key: AiServiceKey): Promise<AiServiceStatus>;
}

interface CreateAiServiceRegistryArgs {
  onStatusChange?: () => void;
  now?: () => number;
}

export function aiServiceTasks(service: AiServiceDeclaration): AiTask[] {
  return [
    ...(service.complete ? (["thread-title", "commit-message"] as const) : []),
    ...(service.transcribe ? (["voice"] as const) : []),
  ];
}

export function aiServiceSupportsTask(
  service: AiServiceDeclaration,
  task: AiTask,
): boolean {
  return task === "voice"
    ? service.transcribe !== undefined
    : service.complete !== undefined;
}

export function aiServiceKey(service: AiServiceRegistration): AiServiceKey {
  return { pluginId: service.pluginId, serviceId: service.id };
}

function mapKey(key: AiServiceKey): string {
  return `${key.pluginId}/${key.serviceId}`;
}

async function readStatus(
  service: AiServiceRegistration,
): Promise<AiServiceStatus> {
  if (!service.status) return { ready: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      service.status(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), STATUS_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
    if (raw === null) return NOT_RESPONDING;
    const parsed = aiServiceStatusSchema.safeParse(raw);
    return parsed.success
      ? parsed.data
      : { ready: false, message: "Reported an invalid status" };
  } catch (error) {
    const message = error instanceof Error ? error.message.trim() : "";
    return {
      ready: false,
      message: message.length > 0 ? message : "Status check failed",
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createAiServiceRegistry(
  args: CreateAiServiceRegistryArgs = {},
): AiServiceRegistry {
  const now = args.now ?? Date.now;
  const services = new Map<string, AiServiceRegistration>();
  const statuses = new Map<AiServiceRegistration, CachedStatus>();
  const inFlight = new Map<AiServiceRegistration, Promise<AiServiceStatus>>();

  function refresh(service: AiServiceRegistration): Promise<AiServiceStatus> {
    const pending = inFlight.get(service);
    if (pending !== undefined) return pending;
    const request = readStatus(service)
      .then((status) => {
        const previous = statuses.get(service)?.status;
        if (services.get(mapKey(aiServiceKey(service))) === service) {
          statuses.set(service, { status, checkedAt: now() });
        }
        if (previous === undefined || previous.ready !== status.ready) {
          args.onStatusChange?.();
        }
        return status;
      })
      .finally(() => inFlight.delete(service));
    inFlight.set(service, request);
    return request;
  }

  return {
    register(pluginId, declaration) {
      const registration = { ...checkDeclaration(declaration), pluginId };
      const key = mapKey(aiServiceKey(registration));
      if (services.has(key)) {
        throw new Error(
          `AI service "${registration.id}" is already registered by this plugin.`,
        );
      }
      services.set(key, registration);
      args.onStatusChange?.();
      let disposed = false;
      return {
        dispose() {
          if (disposed) return;
          disposed = true;
          if (services.get(key) === registration) {
            services.delete(key);
            statuses.delete(registration);
            args.onStatusChange?.();
          }
        },
      };
    },
    get(key) {
      return services.get(mapKey(key)) ?? null;
    },
    list() {
      return [...services.values()];
    },
    peekStatus(key) {
      const service = services.get(mapKey(key));
      if (service === undefined) return null;
      const cached = statuses.get(service);
      if (cached === undefined || now() - cached.checkedAt > STATUS_TTL_MS) {
        void refresh(service);
      }
      return cached?.status ?? null;
    },
    async status(key) {
      const service = services.get(mapKey(key));
      if (service === undefined) {
        return { ready: false, message: "Plugin not loaded" };
      }
      const cached = statuses.get(service);
      if (cached !== undefined && now() - cached.checkedAt <= STATUS_TTL_MS) {
        return cached.status;
      }
      return refresh(service);
    },
  };
}
