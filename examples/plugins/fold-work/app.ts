import {
  definePluginApp,
  type PluginTimelineTransformEntry,
  type PluginTimelineTransformRow,
} from "@get-bb/plugin-sdk/app";

function isMessage(
  entry: PluginTimelineTransformEntry,
): entry is PluginTimelineTransformRow {
  return entry.kind === "user-message" || entry.kind === "assistant-message";
}

function unfold(
  entry: PluginTimelineTransformEntry,
): PluginTimelineTransformRow[] {
  return entry.kind === "group" ? entry.rows.flatMap(unfold) : [entry];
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
      for (const entry of rows) {
        if (isMessage(entry)) {
          flush();
          out.push(entry);
          after = entry.id;
        } else {
          run.push(...unfold(entry));
        }
      }
      flush();
      return out;
    },
  });
});
