import { Threads } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";

export default definePlugin({
  inject: [Threads],
  apply(ctx) {
    ctx.on("threads/beforeDispatch", ({ submission, queuedMessages }) => {
      const isNewDraft =
        submission?.pluginId === ctx.pluginId &&
        submission.data !== null &&
        typeof submission.data === "object" &&
        !Array.isArray(submission.data) &&
        submission.data.kind === "draft";
      const firstQueuedMessage = queuedMessages[0];
      const isQueuedDraft =
        firstQueuedMessage?.waitingOn?.kind === "plugin" &&
        firstQueuedMessage.waitingOn.pluginId === ctx.pluginId;
      return isNewDraft || isQueuedDraft
        ? { action: "wait", reason: "Draft" }
        : { action: "proceed" };
    });
  },
});
