import { toast } from "sonner";
import { experimental_REFERENCE_ACTION_GROUPS as GROUPS } from "@get-bb/plugin-sdk";
import {
  definePluginApp,
  experimental_copyToClipboard,
} from "@get-bb/plugin-sdk/app";

export default definePluginApp((app) => {
  app.slots.experimental_referenceAction({
    id: "openLink",
    title: "Open link",
    icon: "ExternalLink",
    group: GROUPS.open,
    order: 10,
    item: ({ reference, navigate }) =>
      reference.kind === "url"
        ? {
            label: "Open link",
            run() {
              navigate.openUrl(reference.url);
            },
          }
        : null,
  });
  app.slots.experimental_referenceAction({
    id: "copyLink",
    title: "Copy link",
    icon: "Copy",
    group: GROUPS.copy,
    order: 10,
    item: ({ reference }) =>
      reference.kind === "url"
        ? {
            label: "Copy link",
            async run() {
              if (await experimental_copyToClipboard({ text: reference.url })) {
                toast.success("Link copied");
              } else {
                toast.error("Failed to copy link");
              }
            },
          }
        : null,
  });
});
