import { createContext } from "react";

export interface FilePreviewConfirmationSlot {
  confirmedTabs: Map<string, boolean>;
  tabId: string;
}

export const FilePreviewConfirmedFilesContext =
  createContext<FilePreviewConfirmationSlot | null>(null);
