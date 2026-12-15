import {
  bbDesktopClipboardContentSchema,
  bbDesktopClipboardPngSchema,
} from "@bb/desktop-contract";
import { clipboard, ClipboardItem, ipcMain, nativeImage } from "electron";
import {
  BB_DESKTOP_COPY_PNG_CHANNEL,
  BB_DESKTOP_WRITE_CLIPBOARD_CHANNEL,
} from "./desktop-window-command-ipc.js";

export function registerDesktopClipboardIpc(
  applicationWindowWebContentsIds: ReadonlySet<number>,
): void {
  ipcMain.handle(
    BB_DESKTOP_WRITE_CLIPBOARD_CHANNEL,
    async (event, payload: unknown) => {
      if (!applicationWindowWebContentsIds.has(event.sender.id)) {
        throw new Error("Clipboard writes are limited to bb windows");
      }
      const { text, html } = bbDesktopClipboardContentSchema.parse(payload);
      if (html === undefined) {
        await clipboard.writeText(text);
        return;
      }
      await clipboard.write([
        new ClipboardItem({ "text/plain": text, "text/html": html }),
      ]);
    },
  );

  ipcMain.handle(
    BB_DESKTOP_COPY_PNG_CHANNEL,
    async (event, payload: unknown) => {
      if (!applicationWindowWebContentsIds.has(event.sender.id)) {
        throw new Error("Clipboard writes are limited to bb windows");
      }
      const { dataUrl } = bbDesktopClipboardPngSchema.parse(payload);
      const image = nativeImage.createFromDataURL(dataUrl);
      if (image.isEmpty()) {
        throw new Error("copyPng: dataUrl did not decode to an image");
      }
      const bytes = new Uint8Array(image.toPNG());
      await clipboard.write([
        new ClipboardItem({
          "image/png": new Blob([bytes], { type: "image/png" }),
        }),
      ]);
    },
  );
}
