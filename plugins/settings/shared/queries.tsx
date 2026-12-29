import { useEffect, useRef, type ComponentType } from "react";
import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
  type QueryKey,
} from "@tanstack/react-query";
import { System } from "@get-bb/plugin";
import { useEvent, useService } from "@get-bb/plugin/app";
import { showErrorToast, useRealtimeConnectionState } from "@get-bb/plugin/ui";
import { Settings, type SettingsChange } from "../contract";

const READ_RETRIES = 2;
const READ_RETRY_DELAY_MS = 250;

function neverReachedServer(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError") return true;
  if (typeof Reflect.get(error, "status") === "number") return false;
  return (
    Reflect.get(error, "code") === "transport_error" ||
    /failed to fetch|load failed|networkerror/iu.test(error.message)
  );
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    mutationCache: new MutationCache({
      onError(error, _variables, _context, { meta }) {
        if (meta?.showErrorToast === false) return;
        showErrorToast({
          error,
          fallbackMessage:
            typeof meta?.errorMessage === "string"
              ? meta.errorMessage
              : "Request failed.",
        });
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 2000,
        retry: (failures, error) =>
          failures < READ_RETRIES && neverReachedServer(error),
        retryDelay: READ_RETRY_DELAY_MS,
      },
    },
  });
}

const clients = new WeakMap<object, QueryClient>();
function queryClientOf(owner: object): QueryClient {
  let client = clients.get(owner);
  if (client === undefined) {
    client = createQueryClient();
    clients.set(owner, client);
  }
  return client;
}

export function writeOverFetch<T>(
  client: QueryClient,
  queryKey: QueryKey,
  data: T,
): void {
  const reading = client.getQueryState(queryKey)?.fetchStatus !== "idle";
  client.setQueryData<T>(queryKey, data);
  if (!reading) return;
  void client.cancelQueries({ queryKey, exact: true });
  void client.invalidateQueries({ queryKey, exact: true });
}

export function readAgainOn(...changes: readonly SettingsChange[]) {
  return { readAgainOn: changes };
}

export function withQueries<Props extends object>(
  Section: ComponentType<Props>,
): ComponentType<Props> {
  return function SectionWithQueries(props) {
    const client = queryClientOf(useService(System));
    useEvent(Settings, "changed", ({ changes }) => {
      void client.invalidateQueries(
        {
          predicate: ({ meta }) =>
            Array.isArray(meta?.readAgainOn) &&
            meta.readAgainOn.some((change) => changes.includes(change)),
        },
        { cancelRefetch: false },
      );
    });
    const connection = useRealtimeConnectionState();
    const wasReconnecting = useRef(false);
    useEffect(() => {
      if (connection === "connected" && wasReconnecting.current)
        void client.invalidateQueries({}, { cancelRefetch: false });
      wasReconnecting.current = connection === "reconnecting";
    }, [client, connection]);
    return (
      <QueryClientProvider client={client}>
        <Section {...props} />
      </QueryClientProvider>
    );
  };
}
