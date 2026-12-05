import { RefreshIcon } from "~/components/common/RefreshIcon";
import {
  DropdownMenu,
  DropdownMenuDivider,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@astryxdesign/core/DropdownMenu";
import { Spinner } from "@astryxdesign/core/Spinner";
import { ArrowLeftIcon, ChevronRightIcon } from "~/lib/icons";
import { useState } from "react";

import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useTheme } from "~/hooks/useTheme";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { cn } from "~/lib/utils";
import { isHostPath } from "@bb-box/agents-shared/path";

import {
  breadcrumbPathOf,
  type FileBreadcrumb,
  fileBreadcrumbChildren,
  fileBreadcrumbParent,
  fileBreadcrumbs,
  isListableHostFolder,
} from "./filePath";
import { useProjectEntriesQuery } from "./projectFilesQueryState";

interface FileBreadcrumbsProps {
  readonly cwd: string;
  /** Moves the browser to a folder crumb; `""` is the workspace root. */
  readonly onNavigateFolder: (relativePath: string) => void;
  readonly onOpenFile: (relativePath: string) => void;
  readonly projectName: string;
  /** The current path; `""` is the workspace root. */
  readonly relativePath: string;
  /** The deepest path to show: `relativePath`, or a path inside it the browser came up from. */
  readonly trail: string;
  readonly workspaceMutationId: string | null;
}

function pathLabel(path: string, projectName: string): string {
  return path.slice(path.lastIndexOf("/") + 1) || projectName;
}

function BreadcrumbLabel(props: {
  readonly current?: boolean;
  readonly label: string;
  readonly pathLabel: string;
}) {
  return (
    <Tooltip content={props.pathLabel}>
      <span
        className={cn(
          "block max-w-40 truncate rounded-sm px-0.5",
          props.current
            ? "font-medium text-foreground"
            : "text-muted-foreground",
        )}
      >
        {props.label}
      </span>
    </Tooltip>
  );
}

function BreadcrumbMenuContent(props: {
  readonly cwd: string;
  readonly currentFilePath: string;
  readonly directoryPath: string;
  readonly onDirectoryChange: (path: string) => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOpenFile: (path: string) => void;
  readonly projectName: string;
  readonly rootPath: string;
  readonly workspaceMutationId: string | null;
}) {
  const entriesQuery = useProjectEntriesQuery(props.cwd, props.directoryPath);
  useWorkspaceMutationRefresh({
    mutationId: props.workspaceMutationId,
    refresh: entriesQuery.refresh,
    resourceKey: `files:${props.cwd}`,
  });
  const { resolvedTheme } = useTheme();
  const entries = entriesQuery.data?.entries ?? [];
  const entriesTruncated = entriesQuery.data?.truncated ?? false;
  const children = fileBreadcrumbChildren(entries, props.directoryPath);
  const directoryAvailable = entriesQuery.data !== null;
  const parentPath = fileBreadcrumbParent(props.directoryPath);
  const canGoBack =
    props.directoryPath !== props.rootPath &&
    parentPath !== null &&
    (props.rootPath === "" ||
      parentPath === props.rootPath ||
      parentPath.startsWith(`${props.rootPath}/`));

  return (
    // ArrowLeft goes up a folder, as Back does; the rows' key presses bubble here.
    <div
      role="none"
      className="contents"
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" || !canGoBack || parentPath === null)
          return;
        event.preventDefault();
        event.stopPropagation();
        props.onDirectoryChange(parentPath);
      }}
    >
      {canGoBack && parentPath !== null ? (
        <>
          <DropdownMenuItem
            hasCloseOnSelect={false}
            icon={ArrowLeftIcon}
            label={`Back to ${pathLabel(parentPath, props.projectName)}`}
            onClick={() => props.onDirectoryChange(parentPath)}
          />
          <DropdownMenuDivider />
        </>
      ) : null}
      <DropdownMenuGroup key={props.directoryPath}>
        {entriesQuery.isPending && entriesQuery.data === null ? (
          <DropdownMenuItem
            isDisabled
            label={
              <span className="flex items-center gap-2">
                <Spinner size="sm" aria-hidden="true" />
                Loading folder…
              </span>
            }
          />
        ) : entriesQuery.error && entriesQuery.data === null ? (
          <DropdownMenuItem
            hasCloseOnSelect={false}
            label={
              <span className="flex min-w-0 items-center gap-2">
                <RefreshIcon refreshing={entriesQuery.isPending} />
                <span className="min-w-0 flex-1 truncate">
                  Retry loading folder
                </span>
              </span>
            }
            onClick={entriesQuery.refresh}
          />
        ) : !directoryAvailable && !entriesTruncated ? (
          <DropdownMenuItem
            isDisabled
            label="This folder is no longer available."
          />
        ) : children.length === 0 ? (
          <DropdownMenuItem
            isDisabled
            label={
              entriesTruncated
                ? "No entries from this folder are available in the partial workspace index."
                : "This folder is empty."
            }
          />
        ) : (
          <DropdownMenuRadioGroup
            label={pathLabel(props.directoryPath, props.projectName)}
            value={props.currentFilePath}
            onChange={(path) => {
              props.onOpenChange(false);
              props.onOpenFile(path);
            }}
          >
            {children.map((entry) => {
              const row = (
                <span className="flex min-w-0 items-center gap-2">
                  <PierreEntryIcon
                    pathValue={entry.path}
                    kind={entry.kind}
                    theme={resolvedTheme}
                  />
                  <span className="min-w-0 flex-1 truncate" title={entry.path}>
                    {entry.label}
                  </span>
                </span>
              );
              return entry.kind === "directory" ? (
                <DropdownMenuItem
                  key={entry.path}
                  hasCloseOnSelect={false}
                  label={row}
                  endContent={
                    <ChevronRightIcon className="size-4 text-muted-foreground" />
                  }
                  onClick={() => props.onDirectoryChange(entry.path)}
                />
              ) : (
                <DropdownMenuRadioItem
                  key={entry.path}
                  value={entry.path}
                  label={row}
                />
              );
            })}
          </DropdownMenuRadioGroup>
        )}
      </DropdownMenuGroup>
      {entriesQuery.error && entriesQuery.data !== null ? (
        <>
          <DropdownMenuDivider />
          <DropdownMenuItem
            hasCloseOnSelect={false}
            label={
              <span className="flex items-center gap-2">
                <RefreshIcon refreshing={entriesQuery.isPending} />
                Refresh failed — retry
              </span>
            }
            onClick={entriesQuery.refresh}
          />
        </>
      ) : null}
      {entriesTruncated ? (
        <>
          <DropdownMenuDivider />
          <DropdownMenuItem
            isDisabled
            label="Some workspace entries are not shown."
          />
        </>
      ) : null}
    </div>
  );
}

/** The chevron after a folder crumb lists that folder's entries. */
function FolderContentsMenu(
  props: FileBreadcrumbsProps & { readonly crumb: FileBreadcrumb },
) {
  const [open, setOpen] = useState(false);
  const [directoryPath, setDirectoryPath] = useState(props.crumb.path);
  // Opening another file or moving the crumb closes the menu and returns it to the crumb's folder.
  const [shownFor, setShownFor] = useState({
    crumbPath: props.crumb.path,
    relativePath: props.relativePath,
  });
  if (
    shownFor.crumbPath !== props.crumb.path ||
    shownFor.relativePath !== props.relativePath
  ) {
    setShownFor({
      crumbPath: props.crumb.path,
      relativePath: props.relativePath,
    });
    setOpen(false);
    setDirectoryPath(props.crumb.path);
  }

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) setDirectoryPath(props.crumb.path);
  };

  return (
    <DropdownMenu
      isMenuOpen={open}
      onOpenChange={handleOpenChange}
      menuWidth={240}
      renderTrigger={(triggerProps) => (
        <button
          {...triggerProps}
          type="button"
          aria-label={`Browse ${props.crumb.label}`}
          className="relative mx-0.5 flex h-5 w-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none pointer-coarse:after:absolute pointer-coarse:after:-inset-3 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-expanded:bg-accent aria-expanded:text-foreground"
        >
          <ChevronRightIcon className="size-3.5" />
        </button>
      )}
    >
      {open ? (
        <BreadcrumbMenuContent
          cwd={props.cwd}
          currentFilePath={props.relativePath}
          directoryPath={directoryPath}
          onDirectoryChange={setDirectoryPath}
          onOpenChange={handleOpenChange}
          onOpenFile={props.onOpenFile}
          projectName={props.projectName}
          rootPath={props.crumb.path}
          workspaceMutationId={props.workspaceMutationId}
        />
      ) : null}
    </DropdownMenu>
  );
}

function FolderBreadcrumb(props: {
  readonly crumb: FileBreadcrumb;
  /** Below the current folder, kept from where the browser came from. */
  readonly descendant: boolean;
  readonly onNavigate: (path: string) => void;
  readonly projectName: string;
}) {
  return (
    <Tooltip content={props.crumb.path || props.projectName}>
      <button
        type="button"
        onClick={() => props.onNavigate(props.crumb.path)}
        className={cn(
          "relative block max-w-40 cursor-pointer rounded-sm px-0.5 text-left outline-none pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          "text-muted-foreground",
        )}
      >
        <span className="block truncate">{props.crumb.label}</span>
      </button>
    </Tooltip>
  );
}

/**
 * Each folder crumb moves the browser to that folder, and the chevron after it
 * lists the folder's entries. A host path outside the workspace has no contents
 * menu: the browser below already lists the folder it moves to.
 */
export function FileBreadcrumbs(props: FileBreadcrumbsProps) {
  const hostPath = isHostPath(props.relativePath);
  const breadcrumbs = fileBreadcrumbs(props.projectName, props.trail);
  const currentPath = breadcrumbPathOf(props.relativePath);
  const currentIndex = breadcrumbs.findIndex(
    (crumb) => crumb.path === currentPath,
  );

  return (
    <nav aria-label="File path" className="flex h-full">
      <ol className="flex items-center">
        {breadcrumbs.map((crumb, index) => {
          const current = index === currentIndex;
          return (
            <li
              key={crumb.path || "project"}
              className="flex min-w-0 shrink-0 items-center"
              data-file-crumb
              data-current-file-crumb={current}
            >
              {current ? (
                <span aria-current="page">
                  <BreadcrumbLabel
                    current
                    label={crumb.label}
                    pathLabel={crumb.path || props.projectName}
                  />
                </span>
              ) : hostPath && !isListableHostFolder(crumb.path) ? (
                <BreadcrumbLabel label={crumb.label} pathLabel={crumb.path} />
              ) : (
                <FolderBreadcrumb
                  crumb={crumb}
                  descendant={index > currentIndex}
                  onNavigate={props.onNavigateFolder}
                  projectName={props.projectName}
                />
              )}
              {index === breadcrumbs.length - 1 ? null : hostPath ? (
                <ChevronRightIcon
                  aria-hidden
                  className="mx-1 size-3.5 shrink-0 text-muted-foreground"
                />
              ) : (
                <FolderContentsMenu {...props} crumb={crumb} />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
