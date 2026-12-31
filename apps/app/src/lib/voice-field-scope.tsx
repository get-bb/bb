import { createContext, useContext, type ReactNode } from "react";

const VoiceFieldScopeContext = createContext<string | null>(null);

export const VoiceFieldRootScope = VoiceFieldScopeContext.Provider;

export function VoiceFieldScope({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  const parent = useContext(VoiceFieldScopeContext);
  return (
    <VoiceFieldScopeContext.Provider
      value={parent === null ? id : `${parent}/${id}`}
    >
      {children}
    </VoiceFieldScopeContext.Provider>
  );
}

export function useVoiceFieldRecordingKey(field: string): string | null {
  const scope = useContext(VoiceFieldScopeContext);
  return scope === null ? null : `field/${scope}/${field}`;
}

export function interactionVoiceScope(interaction: {
  threadId: string;
  id: string;
}): string {
  return `interaction/${interaction.threadId}/${interaction.id}`;
}
