import {
  definePluginApp,
  type PluginTimelineTransformEntry,
  type PluginTimelineTransformRow,
} from "@get-bb/plugin-sdk/app";

function isMessage(row: PluginTimelineTransformRow): boolean {
  return row.kind === "user-message" || row.kind === "assistant-message";
}

export default definePluginApp((app) => {
  app.slots.experimental_timelineTransform({
    id: "fold-work",
    transform({ rows }) {
      const out: PluginTimelineTransformEntry[] = [];
      let run: PluginTimelineTransformRow[] = [];
      let after = "start";
      const flush = () => {
        if (run.length > 0) {
          out.push({
            kind: "group",
            id: `after:${after}`,
            label:
              run.length === 1
                ? "Worked through 1 step"
                : `Worked through ${run.length} steps`,
            rows: run,
          });
        }
        run = [];
      };
      for (const row of rows) {
        if (isMessage(row)) {
          flush();
          out.push(row);
          after = row.id;
        } else {
          run.push(row);
        }
      }
      flush();
      return out;
    },
  });
});
