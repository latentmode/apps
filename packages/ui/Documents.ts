import { textLimit, type TextAttachment } from "../protocol"

async function pdfText(file: File) {
  const [pdf, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ])
  pdf.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdf.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    useWasm: false,
    useWorkerFetch: false,
  })
  try {
    const document = await task.promise
    if (document.numPages > 250) throw Error("Try a PDF with 250 pages or fewer.")
    let text = ""
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber)
      const content = await page.getTextContent()
      text +=
        content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "")).join("") +
        "\n"
      page.cleanup()
      if (text.length > textLimit) break
    }
    if (!text.trim()) throw Error("No selectable text. Attach a screenshot of the page instead.")
    return text
  } finally {
    await task.destroy()
  }
}

async function docxText(file: File) {
  const { unzipSync } = await import("fflate")
  const path = "word/document.xml"
  const doc = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (entry) => entry.name === path && entry.originalSize <= 8_000_000,
  })[path]
  if (!doc) throw Error("Cannot read this Word document.")
  const xml = new TextDecoder().decode(doc)
  if (/<!DOCTYPE/i.test(xml)) throw Error("Unsupported document.")
  const page = new DOMParser().parseFromString(xml, "application/xml")
  return Array.from(page.getElementsByTagNameNS("*", "p"), (p) =>
    Array.from(p.getElementsByTagNameNS("*", "t"), (node) => node.textContent).join(""),
  ).join("\n")
}

export async function readDocument(file: File): Promise<TextAttachment> {
  const name = file.name.replace(/[\r\n]/g, " ").slice(0, 255)
  if (file.size > 16 * 1024 * 1024) throw Error("Choose a file under 16 MB.")
  let text: string
  if (/\.pdf$/i.test(name) || file.type === "application/pdf") text = await pdfText(file)
  else if (/\.docx$/i.test(name)) text = await docxText(file)
  else {
    if (file.size > textLimit * 4) throw Error("Choose a smaller text file.")
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
    } catch {
      throw Error("Choose a text file, code, PDF, DOCX or image.")
    }
    if (/[\x00-\x08\x0e-\x1a]/.test(text)) throw Error("Binary file. Attach a document or image instead.")
  }
  if (!text.trim()) throw Error("No readable text. Choose an individual file.")
  if (text.length > textLimit) throw Error("Choose a shorter file (120,000 characters maximum).")
  return { name, text }
}
