import { definePlugin } from "@get-bb/plugin-sdk/next";

export default definePlugin({
  inject: ["message/beforeDispatch"],
  apply(ctx) {
    ctx.on("message/beforeDispatch", ({ submission, queuedMessages }) => {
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
