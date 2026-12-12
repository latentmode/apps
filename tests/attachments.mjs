// Use a temporary library and an in-process vision provider, never the user's clipboard.
import { chromium } from "playwright"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { zipSync, strToU8 } from "fflate"
import assert from "node:assert/strict"

const home = realpathSync(mkdtempSync(tmpdir() + "/latent-files-"))
const folder = home + "/demo"
mkdirSync(folder)
const requests = []
const mock = createServer(async (req, res) => {
  if (req.method !== "POST") {
    res.writeHead(200, { "Content-Type": "application/json" })
    return res.end(JSON.stringify({ data: [{ id: "fixture", vision: true, context_length: 131072 }] }))
  }
  let body = ""
  for await (const data of req) body += data
  requests.push(JSON.parse(body))
  const chunk = {
    id: "chatcmpl-1",
    model: "fixture",
    object: "chat.completion.chunk",
    created: 1,
    choices: [
      {
        index: 0,
        delta: { role: "assistant", content: "Received " + requests.length + "." },
        finish_reason: "stop",
      },
    ],
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" })
  res.end("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n")
})
mock.listen(0, "127.0.0.1")
await once(mock, "listening")
const bundle = process.env.LATENT_BUNDLE
const runner = spawn(
  ...(bundle
    ? [bundle + "/MacOS/LatentRunner", [bundle + "/Resources/dist", "--ephemeral-port"]]
    : ["bun", ["apps/runner/main.ts", "dist", "--ephemeral-port"]]),
  {
    env: {
      HOME: home,
      PATH: process.env.PATH,
      FLINT_API_KEY: "fixture",
      FLINT_PORT: String(mock.address().port),
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
)
let browser, page
try {
  const line = (await once(runner.stdout, "data"))[0].toString()
  const origin = line.split(" ")[3]
  const key = readFileSync(home + "/.latent/runner.key", "utf8").trim()
  const post = async (op, data) => {
    const r = await fetch(origin + "/api/" + op, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify(data),
    })
    assert.equal(r.status, 200)
    return await r.json()
  }
  const { id } = await post("project", { input: folder })
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, headless: true })
  page = await browser.newPage({ viewport: { width: 980, height: 660 } })
  page.on("pageerror", console.error)
  page.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 140))
  })
  page.setDefaultTimeout(6000)
  await page.setContent("<p>PDF evidence</p>")
  const files = [
    ["note.pdf", (await page.pdf()).toString("base64")],
    [
      "text.docx",
      Buffer.from(
        zipSync({
          "word/document.xml": strToU8(
            '<w:document xmlns:w="word"><w:p><w:t>Word evidence</w:t></w:p></w:document>',
          ),
        }),
      ).toString("base64"),
    ],
    ["test.ts", Buffer.from("const value = 42").toString("base64")],
    ["unsupported.bin", "AAECAw=="],
  ]
  await page.addInitScript((project) => {
    localStorage.setItem("latent.project", JSON.stringify(project))
    localStorage.setItem("latent.agent.model", JSON.stringify({ engine: "flint", model: "fixture" }))
  }, id)
  const input = page.getByRole("textbox", { name: "Message", exact: true })
  const paste = () =>
    input.evaluate(async (field) => {
      const c = document.createElement("canvas")
      c.width = 184
      c.height = 126
      const ctx = c.getContext("2d")
      ctx.fillStyle = "#dccbfd"
      ctx.fillRect(0, 0, 184, 126)
      ctx.font = "400 24px system-ui"
      ctx.fillStyle = "#222"
      ctx.fillText("Image test", 30, 70)
      const file = new File([await new Promise((resolve) => c.toBlob(resolve))], "screenshot.png", {
        type: "image/png",
      })
      const dt = new DataTransfer()
      dt.items.add(file)
      dt.setData("text/plain", "ignored clipboard fallback")
      field.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }))
    })
  const btn = (name) => page.getByRole("button", { name, exact: true })
  for (const app of ["chat", "agent"]) {
    const { key: ticket } = await post("ticket", {})
    await page.goto(origin + "/" + app + "#ticket=" + ticket)
    await input.fill("Review the files")
    await paste()
    await btn("Remove image 1").click()
    assert.equal(await input.inputValue(), "Review the files")
    await paste()
    await btn("Remove image 1").waitFor()
    await page.locator(".conversation").evaluate((el, files) => {
      const transfer = new DataTransfer()
      for (const [name, encoded] of files)
        transfer.items.add(new File([Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))], name))
      for (const type of ["dragover", "drop"])
        el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
    }, files)
    await page.getByText(/unsupported.bin/).waitFor()
    await page.screenshot({ path: "build/" + app + "-files.png" })
    assert.equal(await page.locator(".filePill").count(), 3)
    await btn("Send message").click()
    await page.locator(".pictures img").waitFor()
    await page
      .getByText(/^Received \d+\.$/)
      .first()
      .waitFor()
    const parts = requests.at(-1).messages.at(-1).content
    assert.match(parts[0].text, /PDF evidence/)
    assert.match(parts[0].text, /Word evidence/)
    assert.match(parts[0].text, /const value = 42/)
    assert.match(parts[1].image_url.url, /^data:image\/png;base64,/)
    const state = await post("state", { app })
    assert.ok(!JSON.stringify(state).includes("base64"))
    await btn("Preview image 1").click()
    await btn("Close dialog").click()
    await paste()
    await btn("Remove image 1").waitFor()
    const expected = requests.length + 1
    if (app === "agent") await input.press("Enter")
    else await btn("Send message").click()
    await page
      .getByText("Received " + expected + ".", { exact: true })
      .first()
      .waitFor()
    assert.equal(requests.at(-1).messages.at(-1).content[1].type, "image_url")
  }
  console.log(
    "Chat and Agent passed clipboard, removable previews, document drops, partial failure, multimodal requests and image-only send.",
  )
} catch (e) {
  if (page) console.error((await page.locator("body").innerText()).slice(-560))
  throw e
} finally {
  await browser?.close()
  if (runner.exitCode === null && !runner.signalCode) runner.kill()
  mock.close()
  rmSync(home, { recursive: true, force: true })
}
