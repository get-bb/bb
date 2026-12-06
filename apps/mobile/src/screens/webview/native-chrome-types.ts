import type { ActionSheet, ChromeSnapshot } from "@bb/mobile-bridge";

export interface NativeChromeOverlayProps {
  snapshot: ChromeSnapshot | null;
  actionSheet: ActionSheet | null;
  onActivate(revision: number, itemId: string, entryId?: string): void;
  onActionSheetResult(id: string, entryId: string | null): void;
}
