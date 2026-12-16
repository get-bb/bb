import type { ComponentType } from "react";
import type { Contribution } from "@bb/plugin-runtime";
import type {
  ThreadViewProps,
  ThreadActionTabProps,
  ThreadDirectiveProps,
} from "@get-bb/plugin/thread-view";
import { usePluginId } from "@/components/plugin/plugin-context";
import { experimental_useAppPanel, useComposerView } from "./plugin-sdk-hooks";
import { useBbNavigate } from "./plugin-navigation-hooks";

type Props = { item: Contribution; active(): boolean } & (
  | { kind: "banner" }
  | {
      kind: "directive";
      threadId: string;
      source: string;
      attributes: Readonly<Record<string, string>>;
    }
  | {
      kind: "actionTab";
      threadId: string;
      params: ThreadActionTabProps["params"];
    }
);

function Banner({
  component,
  actions,
}: {
  component: unknown;
  actions: Omit<ThreadViewProps, "threadId">;
}) {
  const { scope } = useComposerView();
  if (scope.kind !== "thread") return null;
  const Component = component as ComponentType<ThreadViewProps>;
  return (
    <Component key={scope.threadId} {...actions} threadId={scope.threadId} />
  );
}

export default function ThreadOutlet(props: Props) {
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const { item, active } = props;
  const actions: Omit<ThreadViewProps, "threadId"> = {
    openTab(id, { title, params }) {
      return (
        active() &&
        panel.openTab({
          tab: { id, context: { kind: "thread" }, availability: "action" },
          title,
          params,
        })
      );
    },
    toThread(threadId) {
      if (active()) navigate.toThread(threadId);
    },
  };
  if (usePluginId() !== item.pluginId || !active()) return null;
  if (props.kind === "banner")
    return <Banner component={item.component} actions={actions} />;
  if (props.kind === "directive") {
    const Card = item.component as ComponentType<ThreadDirectiveProps>;
    return (
      <Card
        {...actions}
        threadId={props.threadId}
        attributes={props.attributes}
        source={props.source}
      />
    );
  }
  const Tab = item.component as ComponentType<ThreadActionTabProps>;
  return <Tab {...actions} threadId={props.threadId} params={props.params} />;
}
