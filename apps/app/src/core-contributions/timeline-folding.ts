import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { foldTimelineWork } from "@bb/thread-view/timeline-fold-work";

export default definePluginApp((app) => {
  app.slots.experimental_timelineTransform({
    id: "fold-work",
    transform: foldTimelineWork,
  });
});
