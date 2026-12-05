import {
  formatFilePathForClipboard,
  type MediaActionId,
} from "~/model/mediaActions";
import {
  mediaReferenceFileName,
  type MediaReference,
} from "~/model/mediaReference";
import {
  settlePromise,
  squashAtomCommandFailure,
} from "~/model/state/atomCommand";
import {
  AuthFilesystemReadScope,
  type AssetResource,
  type ContextMenuItem,
  sessionGrantsScope,
  type SessionGrantInput,
} from "@bb-box/agents-shared/types";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import {
  cloneElement,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { pageLink } from "../../state/pages";
import { resolveAssetUrl } from "../../assets/resolveAssetUrl";
import { useEnvironmentQuery } from "../../state/query";
import {
  environmentSession,
  readPreparedConnection,
} from "../../state/session";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { stackedThreadToast, toastManager } from "~/toasts";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { downloadMedia, readMediaPng } from "./mediaContent";
import { savesByLink } from "@bb-box/agents-client/pages"; // agents
import { inFrame, saveByLink } from "~/frame"; // agents

export interface MediaActionSource {
  readonly kind: "image" | "video";
  readonly name: string;
  readonly src: string | null;
  readonly reference?: MediaReference;
  readonly asset?: { readonly resource: AssetResource };
  readonly onOpenFile?: () => void;
}

/**
 * agents: whether this can be saved here. In bb box's frame a picture or a video is not saved
 * by its bytes, which Firefox and WebKit load as a frame the shell refuses, but by a link that is
 * answered as a file to save (`saveByLink`): a message's picture and an upload not yet sent have
 * one; what a machine shows and a file a thread keeps do not.
 */
export function savesHere(source: MediaActionSource): boolean {
  if (!inFrame()) return true;
  const resource = source.asset?.resource;
  return resource?._tag === "attachment" && savesByLink(resource.attachmentId);
}

function mediaFileName(source: MediaActionSource): string {
  return (
    (source.reference && mediaReferenceFileName(source.reference)) ||
    source.name ||
    source.kind
  );
}

function allowsHostMedia(session: SessionGrantInput | null) {
  return (
    session === null || sessionGrantsScope(session, AuthFilesystemReadScope)
  );
}

function canReadHostMedia(hostMedia: boolean): boolean {
  if (!hostMedia) return true;
  const result = appAtomRegistry.get(environmentSession.sessionStateAtom);
  return (
    result._tag !== "Failure" &&
    allowsHostMedia(Option.getOrNull(AsyncResult.value(result)))
  );
}

export function useMediaActions(source: MediaActionSource) {
  const hostMedia = Boolean(
    source.asset &&
    (source.asset.resource._tag === "workspace-file" ||
      source.asset.resource._tag === "media-file"),
  );
  const fileSession = useEnvironmentQuery(
    hostMedia ? environmentSession.sessionStateAtom : null,
  );
  const canReadMedia =
    !hostMedia ||
    (fileSession.error === null &&
      fileSession.data !== null &&
      allowsHostMedia(fileSession.data));
  const assertCanReadMedia = () => {
    if (!canReadHostMedia(hostMedia)) {
      throw new Error("This connection cannot read host files.");
    }
  };
  const createAssetUrl = useAtomQueryRunner(pageLink, {
    reportFailure: false,
    refresh: true,
  });
  const actionUrl = async (toSave = false) => {
    assertCanReadMedia();
    if (!source.asset) {
      if (!source.src)
        throw new Error(
          "This media is unavailable. Try reopening the preview.",
        );
      return source.src;
    }
    // agents: a link to save is a link of its own (`savesHere`).
    const resource =
      toSave && source.asset.resource._tag === "attachment"
        ? { ...source.asset.resource, disposition: "attachment" as const }
        : source.asset.resource;
    const connection = readPreparedConnection();
    if (!connection)
      throw new Error("Reconnect to this environment and try again.");
    const result = await createAssetUrl({ resource });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    assertCanReadMedia();
    const url = resolveAssetUrl(connection.httpBaseUrl, result.value.url);
    if (!url) throw new Error("The environment returned an invalid media URL.");
    return url;
  };
  const save = async () => {
    // agents: in bb box's frame, by its link to save (`savesHere`).
    if (inFrame()) {
      if (!savesHere(source)) throw new Error("This cannot be saved here.");
      saveByLink(await actionUrl(true));
      return;
    }
    await downloadMedia(await actionUrl(), mediaFileName(source));
  };
  const copyImage = async () => {
    assertCanReadMedia();
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      throw new Error(
        "Image copying is unavailable. Use a secure browser connection or save the image.",
      );
    }
    // Start the clipboard write in the user gesture; fetching/decoding may finish later.
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": actionUrl().then(readMediaPng) }),
    ]);
  };
  return { save, copyImage, canReadMedia, assertCanReadMedia };
}

export function MediaActions({
  source,
  children,
}: {
  source: MediaActionSource;
  children: ReactElement;
}) {
  const { save, copyImage, canReadMedia, assertCanReadMedia } =
    useMediaActions(source);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const menuOpen = useRef(false);
  const reference = source.reference;
  const tooltip =
    reference?.kind === "file"
      ? reference.path
      : (reference?.url ?? source.name);

  const showMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api || menuOpen.current) return;
    menuOpen.current = true;
    setTooltipOpen(false);
    let failureTitle = "Could not open media menu";
    let progressToast: ReturnType<typeof toastManager.add> | undefined;
    const result = await settlePromise(async () => {
      const noun = source.kind === "image" ? "image" : "video";
      const unavailable =
        !canReadMedia || (source.src === null && source.asset === undefined);
      const canCopyImage =
        typeof navigator !== "undefined" &&
        Boolean(navigator.clipboard?.write) &&
        typeof ClipboardItem !== "undefined";
      const items: ContextMenuItem<MediaActionId>[] = [];
      if (reference?.kind === "file") {
        items.push({ id: "copy-full-path", label: "Copy full path" });
        if (reference.relativePath)
          items.push({ id: "copy-relative-path", label: "Copy relative path" });
      } else if (reference?.kind === "url") {
        items.push({ id: "copy-url", label: "Copy URL" });
      }
      if (source.onOpenFile)
        items.push({
          id: "open-file",
          label: "Open in file viewer",
          disabled: !canReadMedia,
        });
      // agents: in bb box's frame, only what has a link to save (`savesHere`).
      if (savesHere(source))
        items.push({
          id: "save",
          label: `Save ${noun}`,
          disabled: unavailable,
        });
      if (source.kind === "image") {
        items.push({
          id: "copy-image",
          label: "Copy image",
          disabled: unavailable || !canCopyImage,
        });
      }

      const action = await api.contextMenu.show(items, position);
      if (!action) return;
      failureTitle = `Could not ${items.find((item) => item.id === action)?.label.toLowerCase() ?? "complete media action"}`;
      const text =
        action === "copy-full-path" && reference?.kind === "file"
          ? reference.path
          : action === "copy-relative-path" && reference?.kind === "file"
            ? reference.relativePath
            : action === "copy-url" && reference?.kind === "url"
              ? reference.url
              : undefined;
      if (text !== undefined) {
        const clipboardText =
          reference?.kind === "file"
            ? formatFilePathForClipboard(text, reference.path)
            : text;
        await writeTextToClipboard(
          clipboardText,
          reference?.kind === "file" ? "file path" : "URL",
        );
        toastManager.add({
          type: "success",
          title: action === "copy-url" ? "URL copied" : "Path copied",
        });
      } else if (action === "open-file") {
        assertCanReadMedia();
        source.onOpenFile?.();
      } else if (action === "save" || action === "copy-image") {
        progressToast = toastManager.add({
          type: "loading",
          title:
            action === "save"
              ? `Preparing ${noun} download…`
              : "Copying image…",
        });
        await (action === "save" ? save() : copyImage());
        toastManager.update(progressToast, {
          type: "success",
          title: action === "save" ? "Download started" : "Image copied",
        });
      }
    });
    if (AsyncResult.isFailure(result)) {
      const error = squashAtomCommandFailure(result);
      const toast = stackedThreadToast({
        type: "error",
        title: failureTitle,
        description:
          error instanceof Error ? error.message : "The media action failed.",
      });
      if (progressToast) toastManager.update(progressToast, toast);
      else toastManager.add(toast);
    }
    menuOpen.current = false;
  };

  return (
    <Tooltip
      content={<span className="font-mono">{tooltip}</span>}
      isOpen={tooltipOpen}
      onOpenChange={setTooltipOpen}
    >
      <WithTriggerProps
        element={children as ReactElement<HTMLAttributes<HTMLElement>>}
        tabIndex={0}
        onContextMenu={(event: MouseEvent<HTMLElement>) => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          void showMenu(
            event.clientX === 0 && event.clientY === 0
              ? { x: bounds.left, y: bounds.bottom }
              : { x: event.clientX, y: event.clientY },
          );
        }}
        onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
          if (
            event.defaultPrevented ||
            !(
              event.key === "ContextMenu" ||
              (event.shiftKey && event.key === "F10")
            )
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          void showMenu({ x: bounds.left, y: bounds.bottom });
        }}
      />
    </Tooltip>
  );
}

/** The tooltip's trigger: the media element itself, made focusable and given the menu's
 *  handlers. Its own component so the handlers reach cloneElement as props. */
function WithTriggerProps({
  element,
  ...props
}: HTMLAttributes<HTMLElement> & {
  element: ReactElement<HTMLAttributes<HTMLElement>>;
}) {
  return cloneElement(element, props);
}
