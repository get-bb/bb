import { useState } from "react";
import type { OpenTarget, OpenTargets } from "@get-bb/plugin/bb-only";
import { DefaultAppsSection } from "./files";

export default { title: "plugins/Settings/Files" };

const app = (id: string, label: string, icon: string): OpenTarget => ({
  id,
  label,
  icon,
  imageUrl: null,
});
const vsCode = app("vscode", "VS Code", "Code");
const finder = app("finder", "Finder", "Folder");
const terminal = app("terminal", "Terminal", "Terminal");
const defaultApp = app("default-app", "Default App", "ExternalLink");

function DefaultApps(initial: Pick<OpenTargets, "access" | "connected">) {
  const [targets, setTargets] = useState<OpenTargets>({
    ...initial,
    directory: {
      options: [vsCode, finder, terminal, defaultApp],
      selected: finder,
    },
    file: { options: [vsCode, defaultApp], selected: defaultApp },
  });
  return (
    <div className="mx-auto max-w-3xl p-6">
      <DefaultAppsSection
        targets={targets}
        onChoose={(kind, id) =>
          setTargets((current) => {
            const { options } = current[kind];
            const selected = options.find((option) => option.id === id) ?? null;
            return { ...current, [kind]: { options, selected } };
          })
        }
        onOpenUrl={() => {}}
        onRequestAccess={async () => true}
      />
    </div>
  );
}

export const Connected = () => (
  <DefaultApps access="available" connected={true} />
);
export const NotConnected = () => (
  <DefaultApps access="permission-required" connected={false} />
);
export const Blocked = () => <DefaultApps access="denied" connected={false} />;
