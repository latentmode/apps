import { useEffect, useState } from "react"
import { Button, Modal } from "@heroui/react"
import { ChatAttachment, ChatAttachmentGroup } from "@heroui-pro/react/chat-attachment"
import { imageLimit, type TextAttachment } from "../protocol"
import { api, Dialog } from "./shared"

export { ChatAttachmentGroup }

export function pastedFiles(data: DataTransfer) {
  const files = Array.from(data.files)
  if (files.length) return files
  return Array.from(data.items ?? []).flatMap((item) => {
    const file = item.kind === "file" && item.getAsFile()
    return file ? [file] : []
  })
}

// Normalize clipboard formats to raster images. Prefer lossless text in screenshots.
// The canvas strips metadata and keeps a Retina paste within provider request limits.
export async function prepareImage(file: File): Promise<string> {
  if (file.size > 32 * 1024 * 1024) throw Error("Choose an image smaller than 32 MB.")
  if (!/^image\/(png|jpe?g|webp|gif|avif|tiff|heic|heif|bmp)$/i.test(file.type))
    throw Error("Try a PNG or JPEG image.")
  const image = new Image()
  image.src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error("Could not read this image."))
    reader.readAsDataURL(file)
  })
  try {
    await image.decode()
  } catch {
    throw Error("Could not open this image. Try a PNG or JPEG.")
  }
  const canvas = document.createElement("canvas")
  const ctx = canvas.getContext("2d")
  if (!ctx) throw Error("Could not prepare the image.")
  const longest = Math.max(image.naturalWidth, image.naturalHeight)
  for (const size of [2048, 1536, 1024]) {
    const scale = Math.min(1, size / longest)
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    if (size === 2048) {
      const png = canvas.toDataURL("image/png")
      if (png.startsWith("data:image/png;") && png.length <= imageLimit) return png
    }
    ctx.globalCompositeOperation = "destination-over"
    ctx.fillStyle = "#fff"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const jpeg = canvas.toDataURL("image/jpeg", 0.9)
    if (jpeg.startsWith("data:image/jpeg;") && jpeg.length <= imageLimit) return jpeg
  }
  throw Error("Try cropping the screenshot to a smaller area.")
}

export async function loadImage(id: string) {
  const url = await api<string | null>("image", { id })
  if (!url) throw Error("Attachment unavailable.")
  return url
}

export function Picture({
  src,
  index,
  remove,
  surface,
}: {
  src: string
  index: number
  remove?: () => void
  surface?: "composer" | "message"
}) {
  const [open, show] = useState(false)
  const label = "Image " + (index + 1)
  return (
    <ChatAttachment className="picture" mediaType="image" src={src} name={label} surface={surface}>
      <Button
        variant="ghost"
        isIconOnly
        aria-label={"Preview image " + (index + 1)}
        onPress={() => show(true)}
      >
        <img src={src} alt={label} />
      </Button>
      {remove && <ChatAttachment.Remove aria-label={"Remove image " + (index + 1)} onPress={remove} />}
      {open && (
        <Dialog title={label} wide close={() => show(false)}>
          <Modal.Body>
            <img className="max-h-[70vh] object-contain rounded-lg" src={src} alt={label} />
          </Modal.Body>
        </Dialog>
      )}
    </ChatAttachment>
  )
}

export function FileAttachment({
  file,
  remove,
  surface,
}: {
  file: TextAttachment
  remove?: () => void
  surface?: "composer" | "message"
}) {
  const [open, show] = useState(false)
  const bytes = new TextEncoder().encode(file.text).length
  if (surface === "composer") {
    return (
      <ChatAttachment className="filePill" name={file.name} size={bytes} surface="composer">
        <ChatAttachment.Preview />
        <ChatAttachment.Info>
          <ChatAttachment.Name />
          <ChatAttachment.Type />
        </ChatAttachment.Info>
        {remove && <ChatAttachment.Remove aria-label={"Remove " + file.name} onPress={remove} />}
      </ChatAttachment>
    )
  }
  return (
    <ChatAttachment className="sentAttachment" name={file.name} size={bytes} surface="message">
      <button
        type="button"
        className="attachmentTrigger"
        aria-label={"Preview " + file.name}
        onClick={() => show(true)}
      >
        <ChatAttachment.Preview />
        <ChatAttachment.Info>
          <ChatAttachment.Name />
          <ChatAttachment.Type />
          <ChatAttachment.Size />
        </ChatAttachment.Info>
      </button>
      {open && (
        <Dialog title={file.name} wide close={() => show(false)}>
          <Modal.Body>
            <pre className="attachmentPreview">{file.text}</pre>
          </Modal.Body>
        </Dialog>
      )}
    </ChatAttachment>
  )
}

export function SentImage({ id, index }: { id: string; index: number }) {
  const [url, set] = useState<string | null>()
  useEffect(() => {
    let gone = false
    loadImage(id).then(
      (value) => {
        if (!gone) set(value)
      },
      () => {
        if (!gone) set(null)
      },
    )
    return () => {
      gone = true
    }
  }, [id])
  if (url === null) return <span className="sub">Attachment unavailable</span>
  return url ? <Picture src={url} index={index} /> : <span className="picture" />
}
