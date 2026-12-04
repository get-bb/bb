/**
 * bb box's look for a page, the shell's and every app's (docs/app-page.md): `UiProvider` around
 * the page, then Astryx's own components, imported from `@astryxdesign/core` as they are, and
 * these pieces, each of which two pages need (the shell's Settings, Machines' page, hello's).
 */
export { ConfirmDialog } from "./ConfirmDialog.tsx";
export { CopyLine } from "./CopyLine.tsx";
export {
  type DataAttributes,
  EmptyRow,
  Group,
  ListRow,
  Mark,
  Page,
  Refusal,
  Row,
  Section,
  Sheet,
  UnderRow,
} from "./page.tsx";
export { TaskDialog } from "./TaskDialog.tsx";
export { UiProvider } from "./UiProvider.tsx";
