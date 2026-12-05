import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import { MinusIcon, PlusIcon } from "~/lib/icons";
import { useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack } from "@astryxdesign/core/HStack";
import { IconButton } from "@astryxdesign/core/IconButton";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";

export function HtmlRenderDialog(props: {
  readonly src: string;
  readonly title: string;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onClose: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const close = (open: boolean) => {
    if (!open) props.onClose();
  };
  return (
    <Dialog
      isOpen
      onOpenChange={close}
      width="92vw"
      maxHeight="92vh"
      padding={0}
    >
      <DialogHeader
        title={props.title}
        onOpenChange={close}
        endContent={
          <HStack gap={1} vAlign="center">
            <IconButton
              label="Zoom out"
              icon={<MinusIcon className="size-4" />}
              variant="ghost"
              size="sm"
              isDisabled={zoom === 0.5}
              onClick={() => setZoom((value) => value - 0.25)}
            />
            <Button
              label="Reset zoom"
              variant="ghost"
              size="sm"
              onClick={() => setZoom(1)}
            >
              <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
            </Button>
            <IconButton
              label="Zoom in"
              icon={<PlusIcon className="size-4" />}
              variant="ghost"
              size="sm"
              isDisabled={zoom === 2}
              onClick={() => setZoom((value) => value + 0.25)}
            />
          </HStack>
        }
      />
      <div className="h-[min(80vh,calc(100vh-180px))] overflow-auto overscroll-contain p-4 [container-type:size]">
        <div className="h-[100cqh] w-[100cqw]" style={{ zoom }}>
          <HtmlRenderDocument
            src={props.src}
            title={props.title}
            threadRef={props.threadRef}
            className="block size-full"
          />
        </div>
      </div>
    </Dialog>
  );
}
