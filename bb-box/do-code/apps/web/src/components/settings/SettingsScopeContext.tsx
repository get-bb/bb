import { useAtomValue } from "@effect/atom-react";
import { createContext, type ReactNode, useContext } from "react";

import { appSettingsStateAtom } from "../../state/appSettings";
import { useEnvironment } from "../../state/environments";
import { connectedSettingsEnvironment } from "./scopedSettings";

function useResolvedSettingsScope() {
  const available = useEnvironment();
  // The person's settings are written to the server while it is connected and they were read.
  const known = useAtomValue(appSettingsStateAtom).status !== "empty";
  const environment = known ? connectedSettingsEnvironment(available) : null;
  return { available, environment };
}

const SettingsScopeContext = createContext<ReturnType<
  typeof useResolvedSettingsScope
> | null>(null);

export function SettingsScopeProvider({ children }: { children: ReactNode }) {
  const value = useResolvedSettingsScope();
  return <SettingsScopeContext value={value}>{children}</SettingsScopeContext>;
}

export function useOptionalSettingsScope() {
  return useContext(SettingsScopeContext);
}

export function useSettingsScope() {
  const scope = useOptionalSettingsScope();
  if (scope === null)
    throw new Error(
      "Settings scope must be read inside SettingsScopeProvider.",
    );
  return scope;
}
