import { useCallback } from "react";
import { z } from "zod";
import { useCopiedFeedback } from "@bb/shared-ui/copy-button";
import { appToast } from "@/components/ui/app-toast";
import { getBbDesktopInfo } from "@/lib/bb-desktop";
import { getNativeShell } from "@/lib/native-shell/native-shell";
import { buildMessageClipboardHtml } from "./message-clipboard";

interface CopyToClipboardOptions {
  successMessage?: string | null;
  errorMessage?: string | null;
  imageUrl?: string;
}

async function convertImageBlobToPng(blob: Blob): Promise<Blob> {
  if (blob.type.toLowerCase() === "image/png") {
    return blob;
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = document.createElement("img");
    image.src = objectUrl;
    await image.decode();

    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("The browser cannot convert the clipboard image");
    }
    context.drawImage(image, 0, 0);

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((pngBlob) => {
        if (pngBlob) {
          resolve(pngBlob);
          return;
        }
        reject(new Error("The browser cannot encode the clipboard image"));
      }, "image/png");
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function fetchClipboardImage(imageUrl: string): Promise<Blob> {
  const response = await fetch(imageUrl);
  if (!response.ok) {
    throw new Error(
      `The clipboard image request failed with ${response.status}`,
    );
  }
  return convertImageBlobToPng(await response.blob());
}

export interface ClipboardContent {
  text: string;
  html?: string;
  imageUrl?: string;
  imageDataUrl?: string | Promise<string>;
}

async function writeWithDesktopClipboard(
  content: ClipboardContent,
): Promise<boolean> {
  const desktop = getBbDesktopInfo();
  if (desktop?.writeClipboard === undefined) return false;
  try {
    await desktop.writeClipboard(content);
    return true;
  } catch {
    return false;
  }
}

async function writeWithClipboardApi({
  text,
  html,
}: ClipboardContent): Promise<boolean> {
  if (typeof navigator === "undefined") return false;
  try {
    if (html === undefined) {
      if (typeof navigator.clipboard?.writeText !== "function") return false;
      await navigator.clipboard.writeText(text);
      return true;
    }
    if (
      typeof navigator.clipboard?.write !== "function" ||
      typeof ClipboardItem === "undefined"
    ) {
      return false;
    }
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}

function writeWithCopyCommand({ text, html }: ClipboardContent): boolean {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof document.execCommand !== "function"
  ) {
    return false;
  }

  let written = false;
  const writeCopiedContent = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    if (html !== undefined) event.clipboardData.setData("text/html", html);
    event.preventDefault();
    event.stopImmediatePropagation();
    written = true;
  };
  window.addEventListener("copy", writeCopiedContent, true);
  try {
    return document.execCommand("copy") && written;
  } catch {
    return false;
  } finally {
    window.removeEventListener("copy", writeCopiedContent, true);
  }
}

export async function copyToClipboard(
  content: ClipboardContent,
): Promise<boolean> {
  if (content.imageDataUrl !== undefined) {
    return copyPngToClipboard(content.imageDataUrl);
  }
  if (content.imageUrl !== undefined) {
    return copyTextAndImageToClipboard(content.text, content.imageUrl);
  }
  return (
    (await writeWithDesktopClipboard(content)) ||
    (await writeWithClipboardApi(content)) ||
    writeWithCopyCommand(content)
  );
}

function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  const base64 = dataUrl.slice(comma + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "image/png" });
}

async function copyPngToClipboard(
  dataUrl: string | Promise<string>,
): Promise<boolean> {
  const resolvedDataUrl = Promise.resolve(dataUrl);
  void resolvedDataUrl.catch(() => undefined);
  const desktop = getBbDesktopInfo();
  if (desktop?.copyPng !== undefined) {
    try {
      await desktop.copyPng({ dataUrl: await resolvedDataUrl });
      return true;
    } catch {
      return false;
    }
  }
  if (
    typeof navigator === "undefined" ||
    typeof navigator.clipboard?.write !== "function" ||
    typeof ClipboardItem === "undefined"
  ) {
    return false;
  }
  const blob = resolvedDataUrl.then(dataUrlToBlob);
  void blob.catch(() => undefined);
  try {
    const write = navigator.clipboard.write([
      new ClipboardItem({ "image/png": blob }),
    ]);
    await Promise.all([write, blob]);
    return true;
  } catch {
    return false;
  }
}

function reportCopyResult(
  copied: boolean,
  successMessage: string | null | undefined,
  errorMessage: string | null | undefined,
): boolean {
  if (copied) {
    if (successMessage) appToast.success(successMessage);
    return true;
  }
  if (errorMessage) appToast.error(errorMessage);
  return false;
}

export async function copyPngToClipboardWithToast(
  dataUrl: string | Promise<string>,
  {
    successMessage = null,
    errorMessage = "Failed to copy image",
  }: Pick<CopyToClipboardOptions, "successMessage" | "errorMessage"> = {},
): Promise<boolean> {
  let copied = false;
  try {
    copied = await copyToClipboard({ text: "", imageDataUrl: dataUrl });
  } catch {
    copied = false;
  }
  return reportCopyResult(copied, successMessage, errorMessage);
}

async function copyTextAndImageToClipboard(
  text: string,
  imageUrl: string,
): Promise<boolean> {
  const shell = getNativeShell();
  const image = new URL(imageUrl, window.location.href);
  const absoluteImageUrl = image.href;
  const html = text ? buildMessageClipboardHtml(text, absoluteImageUrl) : "";
  if (html && shell?.copyRichText) {
    if (
      image.origin !== window.location.origin ||
      !["http:", "https:"].includes(image.protocol) ||
      image.username ||
      image.password
    )
      return false;
    try {
      const result = await shell.copyRichText(text, html);
      return z.object({ copied: z.literal(true) }).safeParse(result).success;
    } catch {
      return false;
    }
  }
  if (shell?.copyTextAndImage) {
    try {
      const result = await shell.copyTextAndImage(text, absoluteImageUrl);
      return z.object({ copied: z.literal(true) }).safeParse(result).success;
    } catch {
      return false;
    }
  }
  if (
    typeof navigator === "undefined" ||
    typeof navigator.clipboard?.write !== "function" ||
    typeof ClipboardItem === "undefined"
  ) {
    return false;
  }

  try {
    const imageBlob = fetchClipboardImage(imageUrl);
    void imageBlob.catch(() => undefined);
    const clipboardData: Record<string, Blob | Promise<Blob>> = {
      "image/png": imageBlob,
    };
    if (text.length > 0) {
      clipboardData["text/plain"] = new Blob([text], { type: "text/plain" });
      clipboardData["text/html"] = new Blob([html], { type: "text/html" });
    }
    await navigator.clipboard.write([new ClipboardItem(clipboardData)]);
    return true;
  } catch {
    return false;
  }
}

export async function copyToClipboardWithToast(
  text: string,
  {
    successMessage = "Copied",
    errorMessage = "Failed to copy",
    imageUrl,
  }: CopyToClipboardOptions = {},
): Promise<boolean> {
  const copied = await copyToClipboard(
    imageUrl === undefined ? { text } : { text, imageUrl },
  );
  if (!copied && imageUrl && text && (await copyToClipboard({ text }))) {
    appToast.success("Copied text; image could not be copied");
    return true;
  }
  return reportCopyResult(copied, successMessage, errorMessage);
}

export interface ClipboardCopyOptions extends CopyToClipboardOptions {
  text: string;
}

export function useClipboardCopy({
  text,
  successMessage = null,
  errorMessage = "Failed to copy",
  imageUrl,
}: ClipboardCopyOptions) {
  const { copied, markCopied } = useCopiedFeedback();

  const copy = useCallback(async () => {
    if ((!text && !imageUrl) || copied) return;
    const success = await copyToClipboardWithToast(text, {
      successMessage,
      errorMessage,
      imageUrl,
    });
    if (success) markCopied();
  }, [text, imageUrl, copied, successMessage, errorMessage, markCopied]);

  return { copied, copy };
}
