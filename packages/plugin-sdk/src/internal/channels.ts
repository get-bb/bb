import { scoped, wireInput } from "../service.js";
import type { AppRealtime } from "./legacy-realtime.js";
export type ReceiveSignal = (message: {
  pluginId: string;
  channel: string;
  payload: unknown;
}) => void;
export function appRealtime(
  pluginId: string,
  lifetime: AbortSignal,
  subscribe: (receive: ReceiveSignal) => () => void,
): AppRealtime {
  return {
    on(channel, listener, options) {
      const signal = scoped(lifetime, options);
      let active = true;
      let pending = Promise.resolve();
      const release = subscribe((message) => {
        if (
          !active ||
          signal.aborted ||
          message.pluginId !== pluginId ||
          message.channel !== channel.name
        )
          return;
        pending = pending
          .then(async () => {
            if (!active || signal.aborted) return;
            const result = await channel.schema["~standard"].validate(
              wireInput(message.payload, channel.name),
            );
            if (active && !signal.aborted && !result.issues)
              return listener(result.value);
          })
          .catch(() => {
            if (active && !signal.aborted)
              console.error(
                "Plugin event delivery failed",
                pluginId,
                channel.name,
              );
          });
      });
      function stop() {
        if (!active) return;
        active = false;
        signal.removeEventListener("abort", stop);
        release();
      }
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}
