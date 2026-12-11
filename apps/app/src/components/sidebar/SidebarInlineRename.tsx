import { createContext, useContext, type ReactNode } from "react";
import {
  useInlineRename,
  useRenameSessionValue,
  type InlineRenameArgs,
  type InlineRenameEditorProps,
  type RenameController,
} from "@bb/shared-ui/inline-rename";
import { defineSplit } from "@/lib/define-split";

const InlineRenameEditor = defineSplit<InlineRenameEditorProps>({
  id: "sidebar-rename-editor",
  load: () =>
    import("@bb/shared-ui/inline-rename-editor").then(
      (module) => module.InlineRenameEditor,
    ),
  loading: ({ session }) => (
    <span role="status" className="min-w-0 flex-1 truncate">
      {session.name}
    </span>
  ),
  tier: "intent",
});

const RenameSessionDialog = defineSplit<{
  controller: RenameController;
  open: boolean;
}>({
  id: "rename-session-dialog",
  load: () =>
    import("@bb/shared-ui/rename-session-dialog").then(
      (module) => module.RenameSessionDialog,
    ),
  loading: () => null,
  tier: "preload",
  mountWhen: (props) => props.open,
  keepMounted: true,
});

const RenameControllerContext = createContext<RenameController | null>(null);

export function RenameControllerProvider({
  controller,
  children,
}: {
  controller: RenameController;
  children: ReactNode;
}) {
  const dialogOpen =
    useRenameSessionValue(
      controller,
      (session) => session.presentation === "dialog",
    ) ?? false;
  return (
    <RenameControllerContext.Provider value={controller}>
      {children}
      <RenameSessionDialog controller={controller} open={dialogOpen} />
    </RenameControllerContext.Provider>
  );
}

export function useSidebarRename(args: InlineRenameArgs) {
  const controller = useContext(RenameControllerContext);
  if (!controller) {
    throw new Error("useSidebarRename requires a RenameControllerProvider");
  }
  return useInlineRename(args, {
    controller,
    Editor: InlineRenameEditor,
    fitEditorToContent: true,
  });
}
