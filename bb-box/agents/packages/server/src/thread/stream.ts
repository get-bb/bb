import { encodeSse, SSE_HEADERS, SSE_HEARTBEAT } from "@bb-box/agents-protocol";

const SSE_HEARTBEAT_MS = 15_000;

/**
 * A `text/event-stream` response fed by `setup`. `emit` resolves once the client has room, so a
 * slow client slows its producer instead of growing a queue; pi-durable's watches then collapse
 * what the client missed into the newest state.
 */
export function eventStream(
  setup: (
    emit: (value: unknown) => Promise<void>,
    close: () => void,
  ) => Promise<() => void>,
): Response {
  let teardown: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let wake: (() => void) | undefined;
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    wake?.();
    teardown?.();
  };
  const stream = new ReadableStream<Uint8Array>(
    {
      async start(controller) {
        const emit = async (value: unknown) => {
          if (closed) return;
          controller.enqueue(encodeSse(value));
          while (!closed && (controller.desiredSize ?? 1) <= 0) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        };
        const close = () => {
          if (closed) return;
          finish();
          controller.close();
        };
        heartbeat = setInterval(() => {
          if (!closed) controller.enqueue(SSE_HEARTBEAT);
        }, SSE_HEARTBEAT_MS);
        try {
          teardown = await setup(emit, close);
          if (closed) teardown();
        } catch (error) {
          finish();
          controller.error(error);
        }
      },
      pull() {
        wake?.();
        wake = undefined;
      },
      cancel() {
        finish();
      },
    },
    { highWaterMark: 32 },
  );
  return new Response(stream, { headers: SSE_HEADERS });
}
