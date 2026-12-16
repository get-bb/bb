import type { ComponentType } from "react";
import { jsonValueSchema } from "@bb/domain";
import type { PluginAppBuilder } from "@get-bb/plugin-sdk";
import type { Contribution } from "@bb/plugin-runtime";
import { readTimeline, type TimelineProps } from "@get-bb/plugin/timeline-view";

function copyPresentation(
  value: TimelineProps["presentation"],
): TimelineProps["presentation"] {
  if (!value) return null;
  const { label, icon, title, detail, suppress, tint } = value;
  return {
    label: { pending: label.pending, completed: label.completed },
    icon: { glyph: icon.glyph },
    ...(title === undefined ? {} : { title }),
    ...(detail === undefined ? {} : { detail }),
    ...(suppress === undefined ? {} : { suppress }),
    ...(tint === undefined
      ? {}
      : { tint: { light: tint.light, dark: tint.dark } }),
  };
}
export function registerTimeline(
  app: PluginAppBuilder,
  item: Contribution,
  active: () => boolean,
) {
  const { id, component, options, pluginId } = item;
  const View = component as ComponentType<TimelineProps>;
  const choice = readTimeline(id, options);
  const tools = choice.kind === "tools" ? new Set(choice.names) : undefined;
  app.slots.experimental_timelineRenderer({
    kind: choice.kind === "extension" ? pluginId + "/" + id : "tool",
    ...(tools
      ? { ownsTool: (name: string) => active() && tools.has(name) }
      : {}),
    component: ({ row, payload, presentation, thread, Original }) => {
      if (!active()) return <Original />;
      const {
        id,
        threadId,
        turnId,
        kind,
        toolName,
        callId,
        status,
        startedAt,
        completedAt,
      } = row;
      return (
        <View
          row={{
            id,
            threadId,
            turnId,
            kind,
            toolName,
            callId,
            status,
            startedAt,
            completedAt,
          }}
          thread={{ id: thread.id, providerId: thread.providerId }}
          payload={jsonValueSchema.parse(payload)}
          presentation={copyPresentation(presentation)}
          Original={Original}
        />
      );
    },
  });
}
