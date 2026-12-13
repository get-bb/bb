import {
  definePluginApp,
  experimental_THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin-sdk/app";
import { SOURCES_REFERENCE_ACTIONS } from "./ui/reference-actions";
import {
  SourcesContextCardSection,
  SourcesInfoSection,
} from "./ui/SourcesSection";

export default definePluginApp((app) => {
  app.slots.experimental_threadContextItem({
    id: "sources",
    title: "Sources",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 60,
    card: { section: SourcesContextCardSection },
  });
  app.slots.experimental_threadInfoSection({
    id: "sources",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 60,
    component: SourcesInfoSection,
  });
  for (const action of SOURCES_REFERENCE_ACTIONS) {
    app.slots.experimental_referenceAction(action);
  }
});
