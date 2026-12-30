import { useService } from "@get-bb/plugin/app";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Icon } from "@/components/ui/icon";
import { isNonImeKey } from "@/lib/ime-keyboard";
import {
  Share,
  IMAGE_TYPES,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_MESSAGE,
} from "../contract";
import { messageOf } from "../live";

type Draft = { text: string; files: File[] };
const drafts = new Map<string, Draft>();
const empty: Draft = { text: "", files: [] };

function read(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read " + file.name));
    reader.readAsDataURL(file);
  });
}

function Thumbnail({ file }: { file: File }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <img
      ref={image}
      alt={file.name}
      className="size-14 rounded-lg object-cover"
    />
  );
}

export function ChatComposer({
  threadId,
  personId,
  readOnly,
  children,
}: {
  threadId: string;
  personId: string;
  readOnly: boolean;
  children: ReactNode;
}) {
  const share = useService(Share);
  const key = JSON.stringify([threadId, personId]);
  const [draft, setDraft] = useState(() => drafts.get(key) ?? empty);
  const { text, files } = draft;
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  function edit(next: Draft) {
    if (next.text || next.files.length) drafts.set(key, next);
    else drafts.delete(key);
    setDraft(next);
    setError("");
  }
  function attach(incoming: FileList) {
    if (busy || readOnly || !incoming.length) return;
    const next = [...files, ...Array.from(incoming)];
    if (next.length > MAX_IMAGES)
      return setError("Attach up to " + MAX_IMAGES + " images at a time.");
    if (
      next.some(
        (file) => !IMAGE_TYPES.some((type) => type === file.type) || !file.size,
      )
    )
      return setError("Choose a PNG, JPEG, WebP or GIF image.");
    if (next.reduce((sum, file) => sum + file.size, 0) > MAX_IMAGE_BYTES)
      return setError("Images must total 10 MB or less.");
    edit({ text, files: next });
    input.current?.focus();
  }
  const canSend = !busy && (!!text.trim() || !!files.length);
  async function send() {
    if (!canSend || readOnly) return;
    setBusy(true);
    setError("");
    try {
      const images = await Promise.all(
        files.map(async (file) => ({
          name: file.name || "Image",
          content: (await read(file)).split(",")[1]!,
        })),
      );
      await share.sendMessage({
        threadId,
        text: text.trim(),
        ...(images.length ? { images } : {}),
      });
      const latest = drafts.get(key);
      if (latest?.files === files)
        edit({ text: latest === draft ? "" : latest.text, files: [] });
      input.current?.focus();
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  }
  if (readOnly)
    return (
      <>
        {children}
        <p className="border-t border-border p-3 text-center text-xs text-muted-foreground">
          You have read-only access to this chat.
        </p>
      </>
    );
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        if (!busy) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!(
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        ))
          setDragging(false);
      }}
      onDrop={(event) => {
        setDragging(false);
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        attach(event.dataTransfer.files);
      }}
    >
      {children}
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-10 grid place-items-center rounded-xl border-2 border-dashed border-ring bg-background/90 text-sm font-medium">
          Drop images here
        </div>
      )}
      <div className="shrink-0 p-3 pt-2">
        {error && (
          <p role="alert" className="mb-2 text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="rounded-2xl border border-border bg-background p-1.5 shadow-sm focus-within:border-ring">
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2 p-1.5 pb-2">
              {files.map((file, index) => (
                <div key={index} className="relative">
                  <Thumbnail file={file} />
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={"Remove " + file.name}
                    className="absolute -right-1 -top-1 grid size-5 place-items-center rounded-full border border-border bg-background shadow-sm"
                    onClick={() =>
                      edit({ text, files: files.filter((_, i) => i !== index) })
                    }
                  >
                    <Icon name="X" className="size-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-1">
            <input
              type="file"
              hidden
              multiple
              accept={IMAGE_TYPES.join(",")}
              ref={picker}
              aria-label="Choose images"
              onChange={(event) => {
                if (event.target.files) attach(event.target.files);
                event.target.value = "";
              }}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 shrink-0 rounded-full text-muted-foreground"
              aria-label="Attach images"
              disabled={busy || files.length >= MAX_IMAGES}
              onClick={() => picker.current?.click()}
            >
              <Icon name="Paperclip" className="size-4" />
            </Button>
            <Textarea
              ref={input}
              rows={1}
              aria-label="Chat message"
              placeholder="Message people here…"
              maxLength={MAX_MESSAGE}
              value={text}
              onChange={(event) => edit({ text: event.target.value, files })}
              onPaste={(event) => {
                if (!event.clipboardData.files.length) return;
                event.preventDefault();
                event.stopPropagation();
                attach(event.clipboardData.files);
              }}
              onKeyDown={(event) => {
                if (isNonImeKey(event, "Enter") && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              className="field-sizing-content max-h-36 min-h-8 min-w-0 resize-none border-0 px-1 py-1.5 text-sm focus-visible:ring-0"
            />
            <Button
              type="button"
              aria-label="Send message"
              disabled={!canSend}
              onClick={() => void send()}
              size="icon"
              className="size-8 shrink-0 rounded-full"
            >
              <Icon name="ArrowUp" className="size-4" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
