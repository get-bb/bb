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
      const flush = () => {
        const first = run[0];
        if (first !== undefined && run.length > 1) {
          out.push({
            kind: "group",
            id: first.id,
            label: `Worked through ${run.length} steps`,
            rows: run,
          });
        } else {
          out.push(...run);
        }
        run = [];
      };
      for (const row of rows) {
        if (isMessage(row)) {
          flush();
          out.push(row);
        } else {
          run.push(row);
        }
      }
      flush();
      return out;
    },
  });
});
