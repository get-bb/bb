import { experimental_THREAD_INFO_SECTION_GROUPS } from "@get-bb/plugin-sdk";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import workEnvironments from "./thread-info/work-environments";

export default definePluginApp((app) => {
  app.slots.experimental_threadContextItem({
    id: "workEnvironments",
    title: "Worktrees",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 20,
    card: { section: workEnvironments.CardSection },
  });
});
