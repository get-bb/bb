import {
  experimental_copyToClipboard as copyToClipboard,
  experimental_Icon as Icon,
  experimental_InfoList as InfoList,
  experimental_InfoSection as InfoSection,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  useBbNavigate,
  useSettings,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import {
  getThreadContextCardMenuOffsets,
  type ThreadContextCardMenuOffsets,
  THREAD_CONTEXT_CARD_MENU_CONTENT_CLASS,
  THREAD_CONTEXT_CARD_MENU_TRIGGER_CLASS,
} from "@bb/shared-ui/chrome-style-tokens";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Button } from "@bb/shared-ui/button";
import {
  INFO_LIST_ROW_MENU_TRIGGER_CLASS,
  InfoListRow,
} from "@bb/shared-ui/info-list-row";
import { Input } from "@bb/shared-ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@bb/shared-ui/popover";
import { useSidebarSortable } from "@bb/shared-ui/sortable-motion";
import {
  useReorderDnd,
  type ReorderDndContextProps,
} from "@bb/shared-ui/use-reorder-dnd";
import { DndContext } from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  SHOW_SITE_ICONS_SETTING,
  sourceId,
  sourceRef,
  sourcesRpcContract,
  type SourceRef,
  type ThreadSource,
} from "../contract";
import { handleAddRequests } from "./add-requests";
import {
  siteIconUrl,
  sourceDetail,
  sourceIcon,
  sourceLabel,
  sourceTooltip,
} from "./display";
import {
  predictAdd,
  predictMovePinned,
  predictRemove,
  predictSetPinned,
} from "./optimistic";

const LIST_LIMIT = 6;

const NO_SOURCES: readonly ThreadSource[] = [];

function useThreadSourcesState(threadId: string): {
  sources: readonly ThreadSource[];
  loaded: boolean;
} {
  const query = useRpcQuery({
    contract: sourcesRpcContract,
    method: "list",
    input: { threadId },
  });
  return {
    sources: query.data?.sources ?? NO_SOURCES,
    loaded: query.data !== undefined,
  };
}

function useThreadSources(threadId: string): readonly ThreadSource[] {
  return useThreadSourcesState(threadId).sources;
}

function useShowSiteIcons(): boolean {
  return useSettings().values?.[SHOW_SITE_ICONS_SETTING] === true;
}

function copy(text: string, what: string): void {
  void copyToClipboard({ text }).then((copied) => {
    if (copied) toast.success(what + " copied");
    else toast.error("Could not copy the " + what.toLowerCase());
  });
}

function useOpenSource(): (source: ThreadSource) => void {
  const navigate = useBbNavigate();
  return (source) => {
    if (source.type === "link") {
      if (!navigate.openUrl(source.url)) {
        window.open(source.url, "_blank", "noopener,noreferrer");
      }
      return;
    }
    if (
      !navigate.experimental_openFilePreview({
        target: source.fileTarget,
        location: null,
      })
    ) {
      copy(source.path, "Path");
    }
  };
}

function failed(what: string): (error: unknown) => void {
  return (error) => {
    toast.error(error instanceof Error ? error.message : what);
  };
}

function useSourcesMutations(threadId: string) {
  const add = useRpcMutation({
    contract: sourcesRpcContract,
    method: "add",
    optimistic: (input, cache) => {
      cache.update("list", { threadId: input.threadId }, (current) => ({
        sources: predictAdd(current.sources, input),
      }));
    },
  });
  const remove = useRpcMutation({
    contract: sourcesRpcContract,
    method: "remove",
    optimistic: (input, cache) => {
      cache.update("list", { threadId: input.threadId }, (current) => ({
        sources: predictRemove(current.sources, input),
      }));
    },
  });
  const setPinned = useRpcMutation({
    contract: sourcesRpcContract,
    method: "setPinned",
    optimistic: (input, cache) => {
      cache.update("list", { threadId: input.threadId }, (current) => ({
        sources: predictSetPinned(current.sources, input, input.pinned),
      }));
    },
  });
  const movePinned = useRpcMutation({
    contract: sourcesRpcContract,
    method: "movePinned",
    optimistic: (input, cache) => {
      cache.update("list", { threadId: input.threadId }, (current) => ({
        sources: predictMovePinned(current.sources, input, input.before),
      }));
    },
  });
  const addSource = add.mutate;
  useEffect(
    () =>
      handleAddRequests(
        threadId,
        async (request) => (await addSource(request)).source,
      ),
    [addSource, threadId],
  );
  return {
    add(target: string, title: string | null): void {
      add
        .mutate({ threadId, target, title, hostId: null, pinned: false })
        .catch(failed("Could not add it"));
    },
    remove(ref: SourceRef): void {
      remove.mutate({ threadId, ...ref }).catch(failed("Could not remove it"));
    },
    setPinned(ref: SourceRef, pinned: boolean): void {
      setPinned
        .mutate({ threadId, ...ref, pinned })
        .catch(failed(pinned ? "Could not pin it" : "Could not unpin it"));
    },
    movePinned(ref: SourceRef, before: SourceRef | null): void {
      movePinned
        .mutate({ threadId, ...ref, before })
        .catch(failed("Could not move it"));
    },
  };
}

type SourcesMutations = ReturnType<typeof useSourcesMutations>;

interface SourceHandlers {
  onOpen(): void;
  onCopy(): void;
  onTogglePin(): void;
  onRemove(): void;
}

function useSourceHandlers(
  mutations: SourcesMutations,
  source: ThreadSource,
): SourceHandlers {
  const open = useOpenSource();
  const ref = sourceRef(source);
  return {
    onOpen: () => open(source),
    onCopy: () => copy(ref.target, source.type === "link" ? "Link" : "Path"),
    onTogglePin: () => mutations.setPinned(ref, !source.pinned),
    onRemove: () => mutations.remove(ref),
  };
}

function SourceIcon({
  source,
  showSiteIcons,
}: {
  source: ThreadSource;
  showSiteIcons: boolean;
}) {
  const url = showSiteIcons ? siteIconUrl(source) : null;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (url === null || failedUrl === url) {
    return <Icon name={sourceIcon(source)} aria-hidden />;
  }
  return (
    <img
      src={url}
      alt=""
      aria-hidden
      width={14}
      height={14}
      loading="lazy"
      referrerPolicy="no-referrer"
      className="size-3.5 shrink-0 rounded-[3px]"
      onError={() => setFailedUrl(url)}
    />
  );
}

interface PinMove {
  index: number;
  count: number;
  move(toIndex: number): void;
}

function SourceMenu({
  source,
  handlers,
  placement,
  pinMove,
}: {
  source: ThreadSource;
  handlers: SourceHandlers;
  placement: "card" | "info";
  pinMove: PinMove | null;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [offsets, setOffsets] = useState<ThreadContextCardMenuOffsets>({
    sideOffset: 0,
    alignOffset: 0,
  });
  const isLink = source.type === "link";
  const openLabel = isLink ? "Open link" : "Open file";
  const copyLabel = isLink ? "Copy link" : "Copy path";
  const canMoveUp = pinMove !== null && pinMove.index > 0;
  const canMoveDown = pinMove !== null && pinMove.index < pinMove.count - 1;
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open && placement === "card" && triggerRef.current !== null) {
          setOffsets(getThreadContextCardMenuOffsets(triggerRef.current));
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-label={"Actions for " + sourceLabel(source)}
          className={
            placement === "card"
              ? THREAD_CONTEXT_CARD_MENU_TRIGGER_CLASS
              : INFO_LIST_ROW_MENU_TRIGGER_CLASS
          }
        >
          <Icon name="MoreHorizontal" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        alignOffset={offsets.alignOffset}
        sideOffset={offsets.sideOffset}
        className={
          placement === "card"
            ? THREAD_CONTEXT_CARD_MENU_CONTENT_CLASS
            : undefined
        }
        mobileTitle={sourceLabel(source)}
      >
        <DropdownMenuItem textValue={openLabel} onSelect={handlers.onOpen}>
          <Icon name={isLink ? "ExternalLink" : "FileText"} />
          {openLabel}
        </DropdownMenuItem>
        <DropdownMenuItem textValue={copyLabel} onSelect={handlers.onCopy}>
          <Icon name="Copy" />
          {copyLabel}
        </DropdownMenuItem>
        <DropdownMenuItem
          textValue={source.pinned ? "Unpin" : "Pin to top"}
          onSelect={handlers.onTogglePin}
        >
          <Icon name="Pin" />
          {source.pinned ? "Unpin" : "Pin to top"}
        </DropdownMenuItem>
        {canMoveUp ? (
          <DropdownMenuItem
            textValue="Move up"
            onSelect={() => pinMove.move(pinMove.index - 1)}
          >
            <Icon name="ArrowUp" />
            Move up
          </DropdownMenuItem>
        ) : null}
        {canMoveDown ? (
          <DropdownMenuItem
            textValue="Move down"
            onSelect={() => pinMove.move(pinMove.index + 1)}
          >
            <Icon name="ArrowDown" />
            Move down
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem textValue="Remove" onSelect={handlers.onRemove}>
          <Icon name="Trash2" />
          Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Trailing({ source }: { source: ThreadSource }) {
  const detail = source.type === "link" ? null : sourceDetail(source);
  if (detail === null && !source.pinned) return null;
  return (
    <span className="flex min-w-0 items-center gap-1">
      {detail === null ? null : <span className="truncate">{detail}</span>}
      {source.pinned ? (
        <span className="flex shrink-0 items-center [&_[data-icon-root]]:size-3">
          <Icon name="Pin" aria-label="Pinned" />
        </span>
      ) : null}
    </span>
  );
}

interface PinnedOrder {
  sources: readonly ThreadSource[];
  pinMoveFor(source: ThreadSource): PinMove | null;
  dndContextProps: ReorderDndContextProps;
  onClickCapture: MouseEventHandler<HTMLElement>;
  pinnedIds: string[];
}

function usePinnedOrder(
  mutations: SourcesMutations,
  sources: readonly ThreadSource[],
): PinnedOrder {
  const pinned = sources.filter((source) => source.pinned);
  const pinnedIds = pinned.map(sourceId);
  const move = (id: string, toIndex: number) => {
    const from = pinnedIds.indexOf(id);
    if (from === -1 || from === toIndex) return;
    if (toIndex < 0 || toIndex >= pinnedIds.length) return;
    const next = arrayMove(pinned, from, toIndex);
    const moving = next[toIndex];
    if (moving === undefined) return;
    const before = next[toIndex + 1];
    mutations.movePinned(
      sourceRef(moving),
      before === undefined ? null : sourceRef(before),
    );
  };
  const { dndContextProps, onClickCapture } = useReorderDnd({
    onDragEnd: (event) => {
      const over = event.over?.id;
      if (typeof event.active.id !== "string" || typeof over !== "string") {
        return;
      }
      move(event.active.id, pinnedIds.indexOf(over));
    },
  });
  return {
    sources,
    pinnedIds,
    dndContextProps,
    onClickCapture,
    pinMoveFor(source) {
      const id = sourceId(source);
      const index = pinnedIds.indexOf(id);
      if (index === -1 || pinnedIds.length < 2) return null;
      return {
        index,
        count: pinnedIds.length,
        move: (toIndex) => move(id, toIndex),
      };
    },
  };
}

function PinnedSortable({
  order,
  children,
}: {
  order: PinnedOrder;
  children: ReactNode;
}) {
  return (
    <DndContext {...order.dndContextProps}>
      <SortableContext
        items={order.pinnedIds}
        strategy={verticalListSortingStrategy}
      >
        <div onClickCapture={order.onClickCapture}>{children}</div>
      </SortableContext>
    </DndContext>
  );
}

function useSortableRow(source: ThreadSource, pinMove: PinMove | null) {
  const { dragBindings, setNodeRef, style } = useSidebarSortable({
    id: sourceId(source),
    disabled: pinMove === null,
  });
  const { setActivatorNodeRef, listeners } = dragBindings;
  const ref = useCallback(
    (element: HTMLLIElement | null) => {
      setNodeRef(element);
      setActivatorNodeRef(element);
    },
    [setActivatorNodeRef, setNodeRef],
  );
  return {
    ref,
    props: {
      ...listeners,
      style:
        pinMove === null
          ? undefined
          : { ...style, touchAction: "manipulation" },
    },
  };
}

function CardLine({
  mutations,
  source,
  showSiteIcons,
  pinMove,
}: {
  mutations: SourcesMutations;
  source: ThreadSource;
  showSiteIcons: boolean;
  pinMove: PinMove | null;
}) {
  const handlers = useSourceHandlers(mutations, source);
  const sortable = useSortableRow(source, pinMove);
  return (
    <li className="list-none" ref={sortable.ref} {...sortable.props}>
      <ThreadContextCardRow
        leading={<SourceIcon source={source} showSiteIcons={showSiteIcons} />}
        label={sourceLabel(source)}
        title={sourceTooltip(source)}
        trailing={<Trailing source={source} />}
        onClick={handlers.onOpen}
        action={
          <SourceMenu
            source={source}
            handlers={handlers}
            placement="card"
            pinMove={pinMove}
          />
        }
      />
    </li>
  );
}

const HEADER_BUTTON_CLASS =
  "flex size-5 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_[data-icon-root]]:size-3.5";

function AddSourceButton({ mutations }: { mutations: SourcesMutations }) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [title, setTitle] = useState("");
  const submit = () => {
    const value = target.trim();
    if (value.length === 0) return;
    const trimmedTitle = title.trim();
    mutations.add(value, trimmedTitle.length === 0 ? null : trimmedTitle);
    setTarget("");
    setTitle("");
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={HEADER_BUTTON_CLASS}
          aria-label="Add a source"
          title="Add a link or file"
        >
          <Icon name="Plus" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-72 p-3"
        mobileTitle="Add a source"
      >
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <Input
            autoFocus
            aria-label="Link or file path"
            placeholder="Paste a link or file path"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
          <Input
            aria-label="Title"
            placeholder="Title (optional)"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={target.trim().length === 0}
            >
              Add
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function SourcesContextCardSection({
  threadId,
}: ExperimentalThreadContextCardProps) {
  const mutations = useSourcesMutations(threadId);
  const order = usePinnedOrder(mutations, useThreadSources(threadId));
  const showSiteIcons = useShowSiteIcons();
  if (order.sources.length === 0) return null;
  return (
    <InfoSection
      label="Sources"
      count={order.sources.length}
      trailing={<AddSourceButton mutations={mutations} />}
    >
      <PinnedSortable order={order}>
        <InfoList
          items={order.sources}
          getKey={sourceId}
          limit={LIST_LIMIT}
          renderItem={(source) => (
            <CardLine
              mutations={mutations}
              source={source}
              showSiteIcons={showSiteIcons}
              pinMove={order.pinMoveFor(source)}
            />
          )}
        />
      </PinnedSortable>
    </InfoSection>
  );
}

function InfoLine({
  mutations,
  source,
  showSiteIcons,
  pinMove,
}: {
  mutations: SourcesMutations;
  source: ThreadSource;
  showSiteIcons: boolean;
  pinMove: PinMove | null;
}) {
  const handlers = useSourceHandlers(mutations, source);
  const sortable = useSortableRow(source, pinMove);
  return (
    <InfoListRow
      rowRef={sortable.ref}
      rowProps={sortable.props}
      leading={
        <span className="flex items-center text-subtle-foreground [&_[data-icon-root]]:size-3 [&_img]:size-3">
          <SourceIcon source={source} showSiteIcons={showSiteIcons} />
        </span>
      }
      name={sourceLabel(source)}
      title={sourceTooltip(source)}
      context={sourceDetail(source)}
      target={{ kind: "button", onSelect: handlers.onOpen }}
      trailing={
        source.pinned ? (
          <span className="flex items-center text-subtle-foreground [&_[data-icon-root]]:size-3">
            <Icon name="Pin" aria-label="Pinned" />
          </span>
        ) : undefined
      }
      action={
        <SourceMenu
          source={source}
          handlers={handlers}
          placement="info"
          pinMove={pinMove}
        />
      }
    />
  );
}

export function SourcesInfoSection({ threadId }: ExperimentalThreadInfoProps) {
  const { sources, loaded } = useThreadSourcesState(threadId);
  const mutations = useSourcesMutations(threadId);
  const order = usePinnedOrder(mutations, sources);
  const showSiteIcons = useShowSiteIcons();
  if (!loaded) return null;
  return (
    <InfoSection
      label="Sources"
      count={order.sources.length}
      trailing={<AddSourceButton mutations={mutations} />}
    >
      {order.sources.length === 0 ? (
        <p className="py-1 text-xs text-muted-foreground">
          Add links and files with +, or right-click a link in the thread.
        </p>
      ) : (
        <PinnedSortable order={order}>
          <InfoList
            items={order.sources}
            getKey={sourceId}
            limit={LIST_LIMIT}
            renderItem={(source) => (
              <InfoLine
                mutations={mutations}
                source={source}
                showSiteIcons={showSiteIcons}
                pinMove={order.pinMoveFor(source)}
              />
            )}
          />
        </PinnedSortable>
      )}
    </InfoSection>
  );
}
