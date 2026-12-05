import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { MachineTypeSettings } from "./MachineTypeSettings";

export default {
  title: "settings/Machine type",
};

export function DetectedLaptop() {
  return (
    <div className="mx-auto max-w-3xl p-8">
      <MachineTypeSettings
        host={makeHost({
          name: "MacBook Air",
          kind: "laptop",
          detectedKind: "laptop",
          warnWhenOffline: false,
        })}
      />
    </div>
  );
}

export function OverriddenServer() {
  return (
    <div className="mx-auto max-w-3xl p-8">
      <MachineTypeSettings
        host={makeHost({
          name: "omarchy",
          kind: "server",
          detectedKind: "desktop",
          kindOverride: "server",
          notifyWhenOffline: false,
          warnWhenOffline: false,
        })}
      />
    </div>
  );
}
