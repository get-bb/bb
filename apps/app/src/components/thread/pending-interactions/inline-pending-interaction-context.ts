import { createContext } from "react";

export const InlinePendingInteractionContext = createContext<{
  promptShownAbove: string;
} | null>(null);
