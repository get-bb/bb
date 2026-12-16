import { useMemo, useLayoutEffect, type ComponentType } from "react";
import { jsonValueSchema } from "@bb/domain";
import type { Contribution } from "@bb/plugin-runtime";
import type {
  PluginMachineProviderInputsProps,
  PluginEnvironmentProviderInputsProps,
} from "@get-bb/plugin-sdk";
import type {
  InputChange,
  MachineInputProps,
  EnvironmentInputProps,
} from "@get-bb/plugin/provider-inputs";
import { usePluginId } from "@/components/plugin/plugin-context";

function bind(active: () => boolean, update: MachineInputProps["onChange"]) {
  let mounted = false;
  const check = () => {
    if (!mounted || !active())
      throw Error("Provider inputs are no longer active");
  };
  return {
    mount() {
      mounted = true;
      return () => {
        mounted = false;
      };
    },
    change(next: InputChange) {
      check();
      let change: InputChange;
      const status = next?.status;
      if (status === "ready") {
        change = { status: "ready", value: jsonValueSchema.parse(next.value) };
      } else {
        const reason = status === "blocked" ? next.reason : undefined;
        if (typeof reason !== "string" || !reason.trim())
          throw Error("Expected ready inputs or a reason");
        change = { status: "blocked", reason };
      }
      check();
      update(change);
    },
  };
}
type Bound = { item: Contribution; active: () => boolean };
type Props = (
  | PluginEnvironmentProviderInputsProps
  | PluginMachineProviderInputsProps
) &
  Bound;
export function InputOutlet(props: Props) {
  if (usePluginId() !== props.item.pluginId || !props.active()) return null;
  const key =
    "target" in props
      ? JSON.stringify([
          props.projectId,
          props.target.kind,
          props.target.kind === "existing-host" ? props.target.hostId : null,
        ])
      : "machine";
  return <MountedInputs key={key} {...props} />;
}
function MountedInputs(props: Props) {
  const { item, active, value, onChange } = props;
  const events = useMemo(() => bind(active, onChange), [active, onChange]);
  useLayoutEffect(() => events.mount(), [events]);
  const copy = useMemo(() => jsonValueSchema.parse(value), [value]);
  if ("target" in props) {
    const Environment = item.component as ComponentType<EnvironmentInputProps>;
    const target =
      props.target.kind === "existing-host"
        ? { kind: "existing-host" as const, hostId: props.target.hostId }
        : { kind: "new-host" as const };
    return (
      <Environment
        projectId={props.projectId}
        target={target}
        value={copy}
        onChange={events.change}
      />
    );
  }
  const Machine = item.component as ComponentType<MachineInputProps>;
  return <Machine value={copy} onChange={events.change} />;
}
