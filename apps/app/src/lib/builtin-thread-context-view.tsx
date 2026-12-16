import {
  useRef,
  useInsertionEffect,
  type ComponentType,
  type RefCallback,
} from "react";
import type {
  PluginAppBuilder,
  ExperimentalThreadContextSegmentProps,
  ExperimentalThreadContextCardProps,
} from "@get-bb/plugin-sdk";
import type { Contribution } from "@bb/plugin-runtime";
import {
  type ItemProps,
  type SegmentProps,
  readSegment,
  readItem,
} from "@get-bb/plugin/thread-context-view";
import { position } from "./builtin-display";
type Segment = ExperimentalThreadContextSegmentProps;
function Banner({
  active,
  part,
  input,
  View,
}: {
  active: () => boolean;
  part: SegmentProps["part"];
  input: Segment;
  View: ComponentType<ItemProps>;
}) {
  const mount = useRef(false);
  useInsertionEffect(() => {
    mount.current = true;
    return () => {
      mount.current = false;
    };
  }, []);
  const check = () => {
    if (!active() || !mount.current)
      throw Error("Thread segment is no longer active");
  };
  const ref =
    (set: RefCallback<HTMLElement>): RefCallback<HTMLElement> =>
    (node) => {
      check();
      const dispose = set(node);
      return (
        dispose ??
        (() => {
          set(null);
        })
      );
    };
  return (
    <View
      {...position(input)}
      part={part}
      segments={input.segments.map(({ key, pluginId }) => ({ key, pluginId }))}
      isExpanded={input.isExpanded}
      onToggle={() => {
        check();
        input.onToggle();
      }}
      toggleRef={ref(input.toggleRef)}
      collapseRef={ref(input.collapseRef)}
    />
  );
}
export function registerContext(
  app: PluginAppBuilder,
  name: "segment" | "contextItem",
  item: Contribution,
  active: () => boolean,
) {
  const { id, component } = item;
  const View = component as ComponentType<ItemProps>;
  const banner = ({
    action,
    details,
  }: {
    action?: boolean;
    details?: boolean;
  }) => {
    const draw = (part: SegmentProps["part"]) => (props: Segment) => (
      <Banner
        key={props.threadId}
        part={part}
        input={props}
        active={active}
        View={View}
      />
    );
    return {
      summary: draw("summary"),
      ...(action ? { action: draw("action") } : {}),
      ...(details ? { details: draw("details") } : {}),
    };
  };
  if (name === "segment") {
    const { title, group, order, ...parts } = readSegment(item.options);
    app.slots.experimental_threadContextSegment({
      id,
      title,
      group,
      order,
      ...banner(parts),
    });
    return;
  }
  const { title, group, order, banner: parts, card } = readItem(item.options);
  const row = (props: ExperimentalThreadContextCardProps) => (
    <View {...position(props)} part="row" />
  );
  const section = (props: ExperimentalThreadContextCardProps) => (
    <View {...position(props)} part="section" />
  );
  app.slots.experimental_threadContextItem({
    id,
    title,
    group,
    order,
    banner: parts ? banner(parts) : undefined,
    card:
      card === "row" ? { row } : card === "section" ? { section } : undefined,
  });
}
