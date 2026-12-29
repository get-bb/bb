export { appRealtime } from "./channels.js";
export { appActions, scopeAppActions } from "./app-actions.js";
export { createClientRegistry } from "./client-services.js";
export { parseGraphAppEntry, type GraphAppEntry } from "./graph-app.js";
export type {
  CollectedAppSlot,
  AppSlotDeclaration,
  CreateAppOutlet,
} from "./app-slots.js";
export {
  threadActivity,
  type ThreadActivityProps,
} from "../thread-activity.js";
export {
  type ExperimentalSidebarFooterCommandKind,
  type ExperimentalSidebarFooterRuntimeSnapshot,
  type ExperimentalSidebarFooterItemRuntime,
  type CollectedExperimentalSidebarFooterItem,
  type CollectedManagedSidebarFooterItem,
  type CollectedCompatibilitySidebarFooterItem,
  type CollectedSidebarFooterItem,
  adaptSidebarFooterAction,
  getCollectedSidebarFooterItems,
} from "./sidebar-footer-runtime.js";
export {
  type CollectedPluginProviderIconRegistration,
  type CollectedPluginCommandRegistration,
  type CollectedPluginMessageActionRegistration,
  type CollectedPluginAppRegistrations,
  type LegacyThreadPanelActionRegistration,
  type LegacyThreadHeaderActionRegistration,
  type LegacyNavPanelRegistration,
  type CollectedSidebarNavigationRegistration,
  type CollectedFileOpenerRegistration,
  type CollectedThreadContextCardSectionRegistration,
  type CollectedThreadContextItemBanner,
  type CollectedThreadContextItemCard,
  type CollectedThreadContextItemRegistration,
  collectMessageActionRegistration,
  collectThreadChatMessageAction,
  collectPluginAppRegistrations,
} from "./plugin-app-registration-collector.js";
export {
  PLUGIN_APP_COMPONENT_FIELDS,
  registeredComponents,
  registrationComponents,
  type PluginAppComponentPath,
} from "./plugin-app-component-fields.js";
