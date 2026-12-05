/**
 * bb box's look for a page, the shell's and every app's (docs/app-page.md, docs/restyle.md):
 * `UiProvider` around the page (Astryx with bb box's theme, BB's look), then Astryx's own
 * components, imported from `@astryxdesign/core` as they are, and these pieces for the layout
 * a theme cannot carry: a page and its sections, an app's sidebar, the rail's parts, a thread's
 * status. Plain React; nothing here needs more than props.
 */
export { AppCard, CardGrid } from "./cards.tsx";
export { ConfirmDialog } from "./ConfirmDialog.tsx";
export { CopyLine } from "./CopyLine.tsx";
export {
  Card,
  Column,
  type DataAttributes,
  EmptyRow,
  Group,
  ListRow,
  Mark,
  MetaDot,
  MetaLine,
  Note,
  Page,
  Refusal,
  Row,
  Section,
  Sheet,
  UnderRow,
  View,
  ViewHeader,
} from "./page.tsx";
export { Rail, RailEntry, RailGroup, RailMark } from "./rail.tsx";
export {
  Shelf,
  Sidebar,
  SidebarLabel,
  SidebarLayout,
  SidebarLink,
  SidebarSection,
  WorkspaceFoot,
} from "./sidebar.tsx";
export {
  type ThreadIndicator,
  threadIndicator,
  threadIndicatorLabels,
  type ThreadState,
  ThreadStatusGlyph,
  ThreadStatusSlot,
} from "./status.tsx";
export { TaskDialog } from "./TaskDialog.tsx";
export { UiProvider } from "./UiProvider.tsx";
