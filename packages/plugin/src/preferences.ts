import { defineService, local } from "./contract.js";

export interface PreferenceValues {
  "sidebar.organizationMode": "project" | "chronological" | "machine";
  "sidebar.threadGrouping.environment": "auto" | boolean;
  "sidebar.chronologicalSort": "updated" | "created" | "alpha" | "none";
  "sidebar.sortDirection": "default" | "ascending" | "descending";
  "sidebar.sectionOrder": string[];
  "sidebar.manualSectionOrder": string[];
  "sidebar.machineSectionOrder": string[];
  "sidebar.hiddenGroups": string[];
  "sidebar.footerOrder": string[];
  "sidebar.hiddenFooterItems": string[];
  "sidebar.pluginPanelOrder": string[];
  "sidebar.visiblePluginPanels": string[] | null;
  "sidebar.navigationProvider": string;
  "sidebar.threadListProvider": string;
  "sidebar.updates.providerCli": boolean;
  "sidebar.updates.skipped": string[];
  "composer.provider": string;
  "diff.provider": string;
  "sourceCode.provider": string;
  "threadHeader.titleProvider": string;
  "threadRail.outlineProvider": string;
  "fileOpener.byExtension": Record<string, string>;
  "fileOpener.byFilename": Record<string, string>;
  "codeFence.byLanguage": Record<string, string>;
  "messageDirective.byName": Record<string, string>;
  "infoPanel.collapsedSections": string[];
  "threadContextCard.pinned": boolean;
  "threadContextCard.collapsedSections": string[];
}
export type PreferenceKey = keyof PreferenceValues;
export type PreferenceEntry<K extends PreferenceKey> = {
  value: PreferenceValues[K];
  revision: number;
};
export type PreferenceReceipt<K extends PreferenceKey> = {
  key: K;
} & PreferenceEntry<K>;
export type PreferenceSnapshot = {
  preferences: { [K in PreferenceKey]: PreferenceEntry<K> };
};
export const Preferences = defineService("system/preferences", {
  list: local<(signal?: AbortSignal) => Promise<PreferenceSnapshot>>(),
});
export const PreferenceEdits = defineService("system/preferences/edits", {
  set: local<
    <K extends PreferenceKey>(
      key: K,
      input: { expectedRevision: number; value: PreferenceValues[NoInfer<K>] },
    ) => Promise<PreferenceReceipt<K>>
  >(),
  reset:
    local<<K extends PreferenceKey>(key: K) => Promise<PreferenceReceipt<K>>>(),
});
