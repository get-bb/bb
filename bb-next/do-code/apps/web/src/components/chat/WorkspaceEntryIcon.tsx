import { formatAttachmentSize } from "~/model/state/attachments";

import { useFileMetadata } from "../../hooks/useFileMetadata";
import { PierreEntryIcon } from "./PierreEntryIcon";

export function WorkspaceEntryIcon(props: {
  path: string;
  cwd?: string | undefined;
  theme: "light" | "dark";
}) {
  const metadata = useFileMetadata(props.path, props.cwd);
  return (
    <PierreEntryIcon
      pathValue={props.path}
      kind={metadata?.kind === "directory" ? "directory" : "file"}
      theme={props.theme}
    />
  );
}

export function WorkspaceEntryTooltip(props: {
  path: string;
  label?: string;
  cwd?: string | undefined;
}) {
  const metadata = useFileMetadata(props.path, props.cwd);
  return (
    <>
      {props.label ?? props.path}
      {metadata?.byteLength === undefined
        ? null
        : ` · ${formatAttachmentSize(metadata.byteLength)}`}
    </>
  );
}
