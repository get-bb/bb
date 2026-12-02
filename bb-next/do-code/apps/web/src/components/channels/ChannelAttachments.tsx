/**
 * do-code: pictures in a place, as a thread has them. A person attaches them to the box they
 * write in (picked, pasted or dropped), and each is made ready and uploaded at once by the same
 * pieces a thread's composer uses (`composerImageFromFile`, the upload queue), so that sending
 * waits only for what is still on its way. A message's pictures are drawn as a person's message
 * in a thread draws them, and open in the same dialog.
 */
import type { ChannelAttachment } from "@do-code/client/channels"
import { MAX_MESSAGE_IMAGES, type MessageImage } from "@do-code/protocol"
import { useCallback, useEffect, useRef, useState } from "react"

import type { ComposerImageAttachment } from "../../composerDraftStore"
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue"
import { CircleAlertIcon, XIcon } from "../../lib/icons"
import {
  classifyComposerAttachmentFile,
  composerImageFromFile,
  normalizeComposerImageFileMimeType,
} from "../chat/composerAttachmentFiles"
import { ComposerImageThumbnail } from "../chat/ComposerImageThumbnail"
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog"
import { buildExpandedImagePreview, type ExpandedImagePreview } from "../chat/ExpandedImagePreview"

/** The pictures on a box being written in, and what to do with them. */
export type ChannelAttachments = ReturnType<typeof useChannelAttachments>

export function useChannelAttachments() {
  const [images, setImages] = useState<readonly ComposerImageAttachment[]>([])
  const [error, setError] = useState<string | null>(null)
  /** What is on the box now, for the callbacks: changed only through `change`. */
  const imagesRef = useRef<readonly ComposerImageAttachment[]>([])
  const change = useCallback(
    (next: (now: readonly ComposerImageAttachment[]) => readonly ComposerImageAttachment[]) => {
      imagesRef.current = next(imagesRef.current)
      setImages(imagesRef.current)
    },
    [],
  )
  /** Pictures being made ready, which hold their places against the limit meanwhile. */
  const preparing = useRef(0)

  // What is still on the box when it goes is let go, as a thread's draft lets its own go.
  useEffect(
    () => () => {
      for (const image of imagesRef.current) {
        releaseAttachmentUpload(image.id)
        URL.revokeObjectURL(image.previewUrl)
      }
    },
    [],
  )

  const add = useCallback(
    async (files: readonly File[]): Promise<boolean> => {
      let refused: string | null = null
      const accepted: File[] = []
      for (const file of files) {
        const kind = classifyComposerAttachmentFile(file)
        if (kind === "file") {
          refused = "Only pictures can go in a place for now."
          continue
        }
        if (kind === "unsupported-image") {
          refused = `'${file.name}' is not a supported image type. Attach GIF, HEIC, HEIF, JPEG, PNG, or WebP images.`
          continue
        }
        if (imagesRef.current.length + preparing.current + accepted.length >= MAX_MESSAGE_IMAGES) {
          refused = `A message can carry up to ${MAX_MESSAGE_IMAGES} pictures.`
          continue
        }
        accepted.push(normalizeComposerImageFileMimeType(file))
      }
      setError(refused)
      if (accepted.length === 0) return false
      preparing.current += accepted.length
      for (const file of accepted) {
        const prepared = await composerImageFromFile(file).catch(() => ({
          ok: false as const,
          error: `'${file.name}' could not be read as an image.`,
        }))
        preparing.current -= 1
        if (!prepared.ok) {
          setError(prepared.error)
          continue
        }
        startAttachmentUpload({ image: prepared.image })
        change((now) => [...now, prepared.image])
      }
      return true
    },
    [change],
  )

  const remove = useCallback(
    (id: string) => {
      const image = imagesRef.current.find((one) => one.id === id)
      if (image === undefined) return
      releaseAttachmentUpload(id)
      URL.revokeObjectURL(image.previewUrl)
      change((now) => now.filter((one) => one.id !== id))
    },
    [change],
  )

  /**
   * Take the pictures off the box to send them: once each is uploaded, named by its upload.
   * Throws, in words a person reads, when one could not be uploaded; they stay on the box.
   */
  const take = useCallback(async (): Promise<{
    attachments: ChannelAttachment[]
    /** The message was taken: let the previews go. */
    done(): void
  }> => {
    const taken = imagesRef.current
    if (taken.length === 0) return { attachments: [], done: () => {} }
    await awaitAttachmentUploads(taken.map((one) => one.id))
    const uploaded = getUploadedAttachments({ images: taken })
    if (uploaded === null)
      throw new Error("A picture could not be uploaded. Remove it, or try again.")
    change((now) => now.filter((one) => !taken.includes(one)))
    setError(null)
    return {
      attachments: uploaded.map((one) => ({
        type: one.type,
        ...(one.id === undefined ? {} : { id: one.id }),
        name: one.name,
        mimeType: one.mimeType,
        sizeBytes: one.sizeBytes,
      })),
      done: () => {
        for (const image of taken) URL.revokeObjectURL(image.previewUrl)
      },
    }
  }, [change])

  /** Put pictures back on the box: their message was not taken. */
  const restore = useCallback(
    (back: readonly ComposerImageAttachment[]) =>
      change((now) => [...back.filter((one) => !now.includes(one)), ...now]),
    [change],
  )

  return { images, error, setError, add, remove, take, restore }
}

/** The pictures on the box, each with how its upload goes and a way to take it off. */
export function ChannelAttachmentStrip(props: { readonly attachments: ChannelAttachments }) {
  const { images, error } = props.attachments
  const uploads = useAttachmentUploadStore((state) => state.uploadsByImageId)
  const [preview, setPreview] = useState<ExpandedImagePreview | null>(null)
  if (images.length === 0 && error === null) return null
  return (
    <div className="ch-attachments" data-channels-attachments="">
      {images.length === 0 ? null : (
        <div className="ch-attachment-row">
          {images.map((image) => {
            const upload = uploads[image.id]
            return (
              <div
                key={image.id}
                className="ch-attachment"
                data-uploading={upload?.status === "uploading" ? "" : undefined}
                data-failed={upload?.status === "failed" ? "" : undefined}
              >
                <button
                  type="button"
                  className="ch-attachment-open"
                  aria-label={`Preview ${image.name}`}
                  onClick={() => setPreview(buildExpandedImagePreview(images, image.id))}
                >
                  <ComposerImageThumbnail
                    file={image.file}
                    alt={image.name}
                    className="size-full object-cover"
                    fallback={
                      <img
                        src={image.previewUrl}
                        alt={image.name}
                        className="size-full object-cover"
                      />
                    }
                  />
                </button>
                {upload?.status === "failed" ? (
                  <span className="ch-attachment-failed" title={upload.reason}>
                    <CircleAlertIcon className="size-3.5" />
                  </span>
                ) : null}
                <button
                  type="button"
                  className="ch-attachment-remove"
                  aria-label={`Remove ${image.name}`}
                  title="Remove"
                  onClick={() => props.attachments.remove(image.id)}
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            )
          })}
        </div>
      )}
      {error === null ? null : (
        <div className="ch-attachment-error" role="alert">
          {error}
        </div>
      )}
      {preview === null ? null : (
        <ExpandedImageDialog preview={preview} onClose={() => setPreview(null)} />
      )}
    </div>
  )
}

const srcOf = (image: MessageImage) => `data:${image.mimeType};base64,${image.data}`

/** A message's pictures, as a person's message in a thread draws them: a small grid that opens. */
export function ChannelMessageImages(props: {
  readonly messageId: string
  readonly images: readonly MessageImage[]
}) {
  const [preview, setPreview] = useState<ExpandedImagePreview | null>(null)
  const items = props.images.map((image, index) => ({
    type: "image" as const,
    id: `${props.messageId}:${index}`,
    name: `image-${index + 1}.${image.mimeType.slice(6)}`,
    mimeType: image.mimeType,
    sizeBytes: Math.floor((image.data.length * 3) / 4),
    previewUrl: srcOf(image),
  }))
  return (
    <div className="ch-images" data-channels-images="">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="ch-image"
          aria-label={`Preview ${item.name}`}
          onClick={() => setPreview(buildExpandedImagePreview(items, item.id))}
        >
          <img src={item.previewUrl} alt={item.name} decoding="async" />
        </button>
      ))}
      {preview === null ? null : (
        <ExpandedImageDialog preview={preview} onClose={() => setPreview(null)} />
      )}
    </div>
  )
}
