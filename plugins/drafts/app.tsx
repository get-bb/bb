import { toast } from "sonner";
import { Composer } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import type { ComposerMenuItem } from "@get-bb/plugin/ui";

const saveDraft: ComposerMenuItem = {
  id: "drafts",
  label: "Save draft…",
  icon: "EditFile",
  description: "Keep this message in the queue until you send it manually.",
  disabled: (composer) => composer.isSubmittingBlocked,
  run: async ({ composer }) => {
    if (composer.isEmpty) {
      toast.error("Nothing to save", {
        description: "Type a message first, then save it as a draft.",
      });
      return;
    }
    try {
      await composer.submit({
        experimental_mode: "queue-if-active",
        experimental_data: { kind: "draft" },
      });
      toast.success("Draft saved");
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  },
};

export default definePlugin({
  inject: [Composer],
  apply(ctx) {
    ctx.composer.customization.add({
      id: "drafts",
      scopes: ["thread", "new-thread", "threads"],
      sendMenu: [saveDraft],
    });
  },
});
