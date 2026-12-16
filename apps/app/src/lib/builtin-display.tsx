import type { ComponentType } from "react";
import type { PluginAppBuilder } from "@get-bb/plugin-sdk";
import type { Contribution } from "@bb/plugin-runtime";
import {
  AppIcons,
  ProviderIcons,
  type ArtworkProps,
  HomeView,
  AppOverlays,
  ThreadDetails,
  MessageLabels,
  readHome,
  readGroup,
  readOrder,
  readPlacement,
  type MessageLabel,
  type ThreadPosition,
  type RailPosition,
} from "@get-bb/plugin/app-views";

export const displayContracts = [
  AppIcons,
  ProviderIcons,
  HomeView,
  AppOverlays,
  ThreadDetails,
  MessageLabels,
];
export const displayOwners = {
  glyph: AppIcons.id,
  agentIcon: ProviderIcons.id,
  machineIcon: ProviderIcons.id,
  environmentIcon: ProviderIcons.id,
  homeSection: HomeView.id,
  overlay: AppOverlays.id,
  infoRow: ThreadDetails.id,
  infoSection: ThreadDetails.id,
  cardRow: ThreadDetails.id,
  cardSection: ThreadDetails.id,
  headerRow: ThreadDetails.id,
  headerTitle: ThreadDetails.id,
  rail: ThreadDetails.id,
  railOutline: ThreadDetails.id,
  messageLabel: MessageLabels.id,
};
export type Display = keyof typeof displayOwners;
export function displayOptions(name: string, options: unknown) {
  switch (name) {
    case "homeSection":
      return readHome(options);
    case "infoRow":
    case "infoSection":
    case "cardRow":
    case "cardSection":
      return readGroup(options);
    case "headerRow":
    case "rail":
      return readOrder(options);
    case "messageLabel":
      return readPlacement(options);
    default:
      if (options !== undefined)
        throw Error("Unexpected slot options: " + name);
  }
}
export function position({
  threadId,
  projectId,
  environment,
}: {
  threadId: string;
  projectId: string;
  environment: { id: string } | null;
}): ThreadPosition {
  return { threadId, projectId, environmentId: environment?.id ?? null };
}
function label(message: MessageLabel): MessageLabel {
  const { id, threadId, messageSeq, createdAt, turnId, role } = message;
  const common = { id, threadId, messageSeq, createdAt, turnId };
  return role === "assistant"
    ? { ...common, role }
    : { ...common, role, initiator: message.initiator };
}
export function registerDisplay(
  app: PluginAppBuilder,
  name: Display,
  item: Contribution,
) {
  const { id, component, options } = item;
  const slots = app.slots;
  switch (name) {
    case "glyph":
    case "agentIcon":
    case "machineIcon":
    case "environmentIcon": {
      const Graphic = component as ComponentType<ArtworkProps>;
      const icon = ({ className }: ArtworkProps) => (
        <Graphic className={className} />
      );
      if (name === "glyph")
        app.experimental_icons.register({ name: id, component: icon });
      else
        slots.experimental_providerIcon({
          providerKind:
            name === "agentIcon"
              ? "agent"
              : name === "machineIcon"
                ? "machine"
                : "environment",
          providerId: id,
          icon,
        });
      return;
    }
    case "homeSection": {
      const Home = component as ComponentType<{ projectId: string | null }>;
      slots.homepageSection({
        id,
        ...readHome(options),
        component: ({ projectId }) => <Home projectId={projectId} />,
      });
      return;
    }
    case "overlay": {
      const Overlay = component as ComponentType;
      slots.experimental_appOverlay({ id, component: () => <Overlay /> });
      return;
    }
    case "messageLabel": {
      const Label = component as ComponentType<{ message: MessageLabel }>;
      slots.experimental_messageMetadata({
        id,
        ...readPlacement(options),
        component: ({ message }) => <Label message={label(message)} />,
      });
      return;
    }
    case "rail":
    case "railOutline": {
      const Rail = component as ComponentType<RailPosition>;
      const registration = {
        id,
        component: (
          props: Parameters<typeof position>[0] & { visible: boolean },
        ) => <Rail {...position(props)} visible={props.visible} />,
      };
      if (name === "rail")
        slots.experimental_threadRail({
          ...registration,
          ...readOrder(options),
        });
      else slots.experimental_threadRailOutline(registration);
      return;
    }
  }
  const Panel = component as ComponentType<ThreadPosition>;
  const registration = {
    id,
    component: (props: Parameters<typeof position>[0]) => (
      <Panel {...position(props)} />
    ),
  };
  if (name === "headerTitle")
    return slots.experimental_threadHeaderTitle(registration);
  if (name === "headerRow")
    return slots.experimental_threadHeaderRow({
      ...registration,
      ...readOrder(options),
    });
  const grouped = { ...registration, ...readGroup(options) };
  switch (name) {
    case "infoRow":
      return slots.experimental_threadInfoRow(grouped);
    case "infoSection":
      return slots.experimental_threadInfoSection(grouped);
    case "cardRow":
      return slots.experimental_threadContextCardRow(grouped);
    case "cardSection":
      return slots.experimental_threadContextCardSection(grouped);
  }
}
