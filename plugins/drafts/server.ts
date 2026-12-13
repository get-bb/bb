import { definePlugin } from "@get-bb/plugin-sdk/next";

export default definePlugin({
  inject: ["hooks"],
  apply(ctx) {
    ctx.hooks.on("message.dispatch", ({ submission, queuedMessages }) => {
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
