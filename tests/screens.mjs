import { chromium } from "playwright"
import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, rmSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import assert from "node:assert/strict"
mkdirSync("build", { recursive: true })
const tmp = mkdtempSync(join(tmpdir(), "latent-ui-"))
const test = spawn(
  "bun",
  [
    "-e",
    `
import {serve} from "./apps/runner/http";
import {Library} from "./apps/runner/db";
import {Runner} from "./apps/runner/runner";
import {run} from "./apps/runner/providers";
if(!process.env.CHECK_FLINT) {
  const flint=Bun.serve({hostname:"127.0.0.1",port:0,fetch:req=>Response.json(req.method==="POST"?
    {choices:[{message:{content:"Fixed addition in math.py. Tests passed.\\n[[PROJECT]]\\nRun python3 check.py for addition tests."},finish_reason:"stop"}]}:
    {data:[{id:"fixture",context_length:1048576}]})})
  process.env.FLINT_PORT=String(flint.port)
  process.env.FLINT_API_KEY="fixture"
}
const generate = async (r, cast) => {
  if (r.thread.app !== "agent") return run(r,cast)
  if(r.thread.choice.engine==="flint"){
    const body="===\\n--- a/math.py\\n+++ b/math.py\\n@@ -1,1 +1,1 @@\\n-return a - b\\n+return a + b"
    if(await r.approve("Edit math.py?",body)){
      r.activity("Edited math.py  +1 −1",{kind:"patch",body})
      r.activity("Command · Exit 0",{kind:"command",body:"$ python3 check.py\\n\\nAddition tests passed\\n\\nExit 0"})
      const dom=await r.browser({action:"snapshot",tabID:"fixture"})
      if(dom!=="ready")throw Error("Missing pane result")
      r.activity("Read example.com",{kind:"web",body:dom,sources:[{title:"Fixture docs",url:"https://example.com/docs"}]})
      r.text("Fixed addition and checked the result.")
    }
    return
  }
  r.fallback("unavailable","account-default")
  const ok = await r.approve("Save notes.md?", "Write a new file in this project.")
  r.text(r.access + (ok ? " allowed" : " denied"))
}
const token=crypto.randomUUID().replaceAll("-","").repeat(2)
const server=serve(new Runner(new Library(":memory:"), generate),token,process.env.LATENT_TEST_DIST||"./dist",0);
console.log(server.port,token)
`,
  ],
  { stdio: ["ignore", "pipe", "inherit"] },
)
const [port, secret] = await new Promise((r) =>
  test.stdout.once("data", (b) => r(b.toString().trim().split(" "))),
)
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, headless: true })
  const p = await browser.newPage({ viewport: { width: 1080, height: 724 } })
  p.setDefaultTimeout(5000)
  const errors = []
  p.on("pageerror", (e) => {
    errors.push(e.message)
    console.error(e.message.slice(0, 230))
  })
  p.on("console", (m) => {
    if (m.type() === "error") console.error(m.text().slice(0, 180))
  })
  const snap = async (name) => {
    await p.waitForTimeout(390)
    await p.screenshot({ path: `build/${name}.png` })
  }
  const open = async (name) => {
    const session = await fetch("http://127.0.0.1:" + port + "/api/ticket", {
      method: "POST",
      headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
      body: "{}",
    })
    const { key } = await session.json()
    await p.goto("http://127.0.0.1:" + port + "/" + name + "#ticket=" + key)
    await p.getByText("Local runner").first().waitFor({ state: "attached" })
    const mark = p.locator(".brand img")
    await mark.evaluate((image) => image.decode())
    const icon = "/assets/" + name + ".svg"
    assert.equal(await mark.getAttribute("src"), icon)
    assert.equal(await p.locator('link[rel="icon"]').getAttribute("href"), icon)
  }
  const btn = (name) => p.getByRole("button", { name, exact: true })
  const input = p.getByRole("textbox", { name: "Message", exact: true })
  const fullID = "latentmode/Qwen4-35B-A3B-Q4X-min-heretic-heavy"
  const pick = p.locator(".pick")
  const simulateFlint = async (ids) => {
    await p.unroute("**/api/models")
    await p.route("**/api/models", (route) => {
      assert.deepEqual(route.request().postDataJSON(), { localOnly: true })
      return route.fulfill({ json: { flint: ids } })
    })
  }
  const checkModelLabel = async () => {
    await pick.filter({ hasText: "min-heretic-heavy" }).waitFor({ timeout: 6500 })
    // Move onto the trigger from outside so React Aria sees pointer input after typing.
    await p.mouse.move(1, 1)
    await pick.hover()
    const tip = p.getByRole("tooltip").filter({ hasText: fullID })
    await tip.waitFor()
    await pick.click()
    const item = p.getByRole("option", { name: fullID, exact: true })
    await item.hover()
    await p.locator(".modelInfo[data-visible]").getByText(fullID, { exact: true }).waitFor()
    await p.keyboard.press("Escape")
    await item.waitFor({ state: "hidden" })
    await p.mouse.move(1, 1)
  }
  const checkPrimary = async (button) => {
    // The gradient used to disappear for one frame as the press started.
    await button.hover()
    try {
      await p.mouse.down()
      const frames = await button.evaluate(async (el) => {
        const samples = []
        for (let i = 0; i < 8; i++) {
          const style = getComputedStyle(el)
          samples.push([style.backgroundColor, style.backgroundImage])
          await new Promise(requestAnimationFrame)
        }
        return samples
      })
      for (const [fill, face] of frames) {
        assert.match(fill, /^rgb\(/)
        assert.match(face, /linear-gradient/)
      }
    } finally {
      await p.mouse.move(1, 1)
      await p.mouse.up()
    }
  }
  const opaque = async (selector) => {
    const color = await p
      .locator(selector)
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor)
    assert.doesNotMatch(color, /rgba\(|\/\s*0?\.|transparent/)
  }
  await open("chat")
  await snap("chat")
  const sendButton = btn("Send message")
  assert.ok(await sendButton.isDisabled())
  assert.equal(await sendButton.evaluate((el) => getComputedStyle(el).backgroundImage), "none")
  await p.getByRole("heading", { name: /^New chat/ }).waitFor()
  assert.equal(await input.evaluate((el) => el === document.activeElement), true)
  assert.equal(await p.locator(".conversation .starters").count(), 0)
  const position = await p.locator(".composer").boundingBox()
  assert.ok(Math.abs(position.y + position.height / 2 - 724 / 2) < 95)

  if (process.env.CHECK_FLINT) {
    await p.locator(".pick").click()
    await snap("chat-picker")
    await opaque(".model-selector__popover")
    await p.keyboard.press("Escape")
  }
  await p
    .locator("input[type=file]")
    .first()
    .setInputFiles({ name: "note.md", mimeType: "text/plain", buffer: Buffer.from("A test file") })
  await p.getByText("note.md").waitFor()
  await input.fill("Waiting for edits")
  await checkPrimary(sendButton)
  await btn("Settings").click()
  await p.getByRole("heading", { name: "Settings" }).waitFor()
  await p.getByRole("dialog").waitFor({ state: "hidden" })
  assert.equal(new URL(p.url()).hash, "#settings")
  assert.equal(await input.isVisible(), false)
  await p.goBack()
  await input.waitFor()
  assert.equal(await input.inputValue(), "Waiting for edits")
  await btn("Remove file").click()
  await btn("Write").press("Enter")
  await p.waitForFunction(() => document.activeElement === document.querySelector(".composer textarea"))
  assert.match(await input.inputValue(), /^Waiting for edits\n\nWrite the opening/)
  assert.equal(await p.locator(".conversation.fresh").count(), 1)
  await input.press("End")
  await input.press("a")
  assert.ok((await input.inputValue()).endsWith("a"))
  await input.fill("")
  assert.equal(await p.getByRole("tab", { name: "Scenes" }).count(), 0)
  await open("scenes")
  await btn("Library").waitFor()
  await snap("scenes-empty")
  const gallery = p.locator(".gallery")
  assert.equal(await gallery.locator(".portrait").count(), 3)
  await btn("Customize Mira Vale").click()
  assert.equal(await p.getByLabel("Name", { exact: true }).inputValue(), "Mira Vale")
  await btn("Cancel").click()
  await btn("New character").click()
  await snap("editor")
  await opaque(".pop.modal__dialog")
  await p.getByLabel("Name", { exact: true }).fill("Avery")
  await checkPrimary(btn("Create character"))
  assert.equal(await btn("Cancel").evaluate((el) => getComputedStyle(el).boxShadow), "none")
  const marble = p.locator(".choices > .portrait svg")
  await btn("Teal marble").click()
  const averyPattern = await marble.locator("path").first().getAttribute("transform")
  const averyColor = await marble.locator("path").first().getAttribute("fill")
  assert.ok(averyPattern && averyColor)
  await p.getByLabel("Opening line").fill("Meet me at the observatory.")
  await btn("Create character").click()
  await p.getByText("Meet me at the observatory.").waitFor()
  await snap("roleplay")
  await btn("Dialogue").click()
  const sceneDraft = await input.inputValue()
  assert.match(sceneDraft, /told you/)
  assert.equal(await p.locator(".ongoing").count(), 0)
  await btn("Switch character, Avery").click()
  await opaque(".startMenu")
  await p.getByRole("menuitem", { name: "New character" }).click()
  await p.getByLabel("Name", { exact: true }).fill("June North")
  assert.notEqual(await marble.locator("path").first().getAttribute("transform"), averyPattern)
  await p.getByLabel("Upload portrait", { exact: true }).setInputFiles("native/icons/scenes.png")
  await p.locator(".choices > .portrait img").waitFor()
  await btn("Create character").click()
  await btn("Switch character, June North").click()
  assert.equal(await input.inputValue(), "")
  await p.getByRole("menuitem", { name: /Avery/ }).click()
  await btn("Switch character, Avery").waitFor()
  assert.equal(await input.inputValue(), sceneDraft)
  await btn("Library").click()
  assert.equal(await btn("Chat with Avery").locator(".portrait").getAttribute("data-color"), "Teal")
  await p.setViewportSize({ width: 320, height: 560 })
  assert.ok(await gallery.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await p.setViewportSize({ width: 1080, height: 724 })
  await btn("New story").click()
  await p.getByLabel("Title", { exact: true }).fill("Lost Harbor")
  await btn("Create story").click()
  await p.getByLabel("Manuscript").fill("I watched the ship return.")
  await p.getByText(/5 words · Saved/).waitFor()
  await snap("story")
  const cast = p.getByRole("dialog", { name: "Cast & continuity" })
  const notes = cast.getByLabel("Continuity notes")
  const member = (name) => cast.getByRole("checkbox", { name, exact: true })
  await btn("Cast & continuity").click()
  await cast.waitFor()
  await opaque(".castDrawer")
  await snap("cast")
  const panel = await cast.boundingBox()
  assert.ok(panel.x > 540 && Math.abs(panel.x + panel.width - 1080) < 1)
  const avatar = cast.locator(".castOption").filter({ hasText: "Avery" }).locator("svg path").first()
  assert.equal(await avatar.getAttribute("transform"), averyPattern)
  assert.equal(await avatar.getAttribute("fill"), averyColor)
  await cast.locator(".castOption img").waitFor()
  await btn("Select all").click()
  assert.ok(await member("June North").isChecked())
  await btn("Clear all").click()
  assert.ok(!(await member("June North").isChecked()))
  await cast.getByText("Avery", { exact: true }).click()
  assert.ok(await member("Avery").isChecked())
  await btn("New character").click()
  await p.getByLabel("Name", { exact: true }).fill("Theo")
  await btn("Create character").click()
  await member("Theo").waitFor({ state: "attached" })
  assert.ok(await member("Theo").isChecked())
  await notes.fill("Only Avery has the tide tables.")
  await btn("Expand notes").click()
  assert.equal(await member("Avery").count(), 0)
  await btn("Show cast").click()
  assert.equal(await notes.inputValue(), "Only Avery has the tide tables.")
  await cast.getByRole("status").filter({ hasText: "Saved" }).waitFor()
  await btn("Done").click()
  await cast.waitFor({ state: "hidden" })
  const instruction = p.getByLabel("Story instruction")
  await instruction.fill("A second ship")
  if (!process.env.CHECK_FLINT) {
    await simulateFlint([fullID])
    await checkModelLabel()
    await p.unroute("**/api/models")
    assert.equal(await instruction.inputValue(), "A second ship")
    await instruction.focus()
  }
  await p.keyboard.press("Control+,")
  await p.getByRole("heading", { name: "Settings" }).waitFor()
  await btn("Back to Scenes").click()
  await instruction.waitFor()
  assert.equal(await instruction.inputValue(), "A second ship")
  await p.reload()
  await btn("Library").waitFor()
  assert.equal(await p.title(), "Latent Scenes")
  await btn("Chat with June North").locator("img").waitFor()
  await snap("scenes")
  await p.keyboard.press("Control+n")
  await p.getByLabel("Title", { exact: true }).waitFor()
  await btn("Cancel").click()
  await p.locator(".gallery").getByText("Lost Harbor").click()
  const manuscript = p.getByLabel("Manuscript", { exact: true })
  assert.equal(await manuscript.inputValue(), "I watched the ship return.")
  await p.setViewportSize({ width: 320, height: 560 })
  await btn("Cast & continuity").click()
  await notes.waitFor()
  assert.ok(await member("Theo").isChecked())
  assert.ok(await member("Avery").isChecked())
  assert.ok(!(await member("June North").isChecked()))
  assert.equal(await notes.inputValue(), "Only Avery has the tide tables.")
  assert.ok(await cast.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await p.keyboard.press("Escape")
  await cast.waitFor({ state: "hidden" })
  await p.setViewportSize({ width: 1080, height: 724 })
  await manuscript.fill("I watched the ship return at dusk.")
  await p.getByText(/7 words · Saved/).waitFor()
  await btn("Settings").click()
  await btn("Back to Scenes").click()
  await manuscript.waitFor()
  await btn("Back to Scenes").click()
  await btn("Chat with Avery").click()
  await p.getByText("Meet me at the observatory.").waitFor()
  await p.reload()
  await p.locator(".gallery").getByText("Lost Harbor").click()
  assert.equal(await manuscript.inputValue(), "I watched the ship return at dusk.")
  await p.route("**/api/state", async (route) => {
    const state = await (await route.fetch()).json()
    const avery = state.items.find((item) => item.title === "Avery")
    for (const [updated, title] of ["Earlier", "Latest"].entries()) {
      state.items.push({
        kind: "thread",
        app: "scenes",
        id: title,
        title,
        updated,
        character: avery.id,
        choice: { engine: "flint", model: "fixture" },
        messages: [{ role: "user", text: title }],
      })
    }
    await route.fulfill({ json: state })
  })
  await p.reload()
  await btn("Resume Latest").click()
  await p.locator(".ongoing .user").getByText("Latest").waitFor()
  assert.equal(await p.locator(".startHeading").count(), 0)
  await p.unroute("**/api/state")
  await open("chat")
  await input.waitFor()
  assert.equal(await p.getByText("Avery", { exact: true }).count(), 0)
  assert.equal(await p.getByText("Lost Harbor", { exact: true }).count(), 0)
  await p.getByRole("button", { name: /^Search/ }).click()
  await p.getByPlaceholder("Search chats…").fill("Harbor")
  await p.getByText("No results yet.").waitFor()
  await p.keyboard.press("Escape")
  await input.waitFor()
  await btn("Settings").click()
  await snap("settings")
  await p.getByText("Light", { exact: true }).click()
  await snap("settings-light")
  assert.equal(await p.locator("html").getAttribute("class"), "light")
  assert.equal(await btn("Refresh connections").count(), 0)
  if (!process.env.CHECK_FLINT) {
    await simulateFlint([])
    await p.locator(".localInfo").getByText("Offline").waitFor()
    await simulateFlint([fullID])
    await p.locator(".localInfo").getByText(fullID, { exact: true }).waitFor()
  }
  await btn("Save").click()
  await snap("light")
  if (!process.env.CHECK_FLINT) {
    await checkModelLabel()
    await p.unroute("**/api/models")
  }
  if (process.env.CHECK_FLINT) {
    await p.locator(".pick").click()
    await snap("light-picker")
    await opaque(".model-selector__popover")
    await p.keyboard.press("Escape")
  }
  if (process.env.CHECK_FLINT) {
    await input.fill("Write exactly this line and nothing else: The boat returned.")
    await input.press("Enter")
    await btn("Copy reply").last().waitFor({ timeout: 65000 })
    await snap("reply")
    assert.ok((await p.locator(".assistant").last().innerText()).includes("boat"))
    await p.reload()
    await p.locator(".threadBtn").first().click()
    await btn("Copy reply").last().waitFor()
  }
  await btn("Settings").click()
  await p.getByText("Dark", { exact: true }).click()
  await btn("Save").click()
  await p.route("**/api/state", async (route) => {
    const snapshot = await (await route.fetch()).json()
    snapshot.services.agents.codex = true
    snapshot.services.agents.agy = true
    snapshot.services.flint = ["fixture"]
    await route.fulfill({ json: snapshot })
  })
  await p.addInitScript(() => {
    if (location.pathname === "/agent")
      window.webkit = {
        messageHandlers: {
          agentPane: {
            postMessage: async (command) => {
              if (!command.session || command.tabID !== "fixture" || command.action !== "snapshot")
                throw Error("Wrong tab")
              return "ready"
            },
          },
        },
      }
  })
  await open("agent")
  await snap("agent")
  assert.equal(await btn("New project").count(), 0)
  assert.equal(await btn("Create project").count(), 0)
  await btn("Open folder").click()
  assert.equal(await btn("Browse for a folder").count(), 0)
  await p.getByLabel("Folder path").fill(tmp)
  await btn("Open folder").last().click()
  await input.waitFor()
  await snap("task")
  assert.equal(await btn("Project changes").count(), 0)
  assert.equal(await btn("Review changes").count(), 0)
  await input.fill("Keep my notes")
  await btn("Run tests").click()
  assert.match(await input.inputValue(), /^Keep my notes\n\nRun/)
  const draft = await input.inputValue()
  const switcher = btn("Switch project, " + basename(tmp))
  await switcher.click()
  await opaque(".startMenu")
  assert.equal(await p.getByRole("menuitem", { name: "New project" }).count(), 0)
  await p.getByRole("menuitem", { name: "Open folder" }).click()
  const folder = "second-project-with-a-long-name-for-narrow-windows"
  mkdirSync(join(tmp, folder))
  execFileSync("git", ["init", "-q"], { cwd: join(tmp, folder) })
  await p.getByLabel("Folder path").fill(join(tmp, folder))
  await btn("Open folder").last().click()
  const second = btn("Switch project, " + folder)
  await second.waitFor()
  await btn("Project changes").waitFor()
  await btn("Review changes").waitFor()
  assert.equal(await input.inputValue(), "")
  await p.setViewportSize({ width: 320, height: 560 })
  assert.ok(await p.locator(".startHeading").evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.ok(await p.locator(".startIdeas").evaluate((el) => el.clientHeight < 40))
  await second.click()
  await p.locator(".projectOption").getByText(basename(tmp), { exact: true }).click()
  await switcher.waitFor()
  assert.equal(await input.inputValue(), draft)
  await p.setViewportSize({ width: 1080, height: 724 })
  await input.fill("First line\nSecond line\nLast line")
  const promptBox = await input.boundingBox()
  const toolbar = await p.locator(".composer .prompt-input__toolbar").boundingBox()
  const shell = await p.locator(".composer").boundingBox()
  const send = await p.locator(".composer .send").boundingBox()
  assert.ok(toolbar.y >= promptBox.y + promptBox.height - 1)
  const bottom = shell.y + shell.height - send.y - send.height
  const right = shell.x + shell.width - send.x - send.width
  assert.ok(bottom >= 8 && bottom <= 14 && Math.abs(right - bottom) <= 2)
  await input.fill("Keep my task")
  await btn("Settings").click()
  await p.getByRole("heading", { name: "Connections" }).waitFor()
  await p.getByRole("dialog").waitFor({ state: "hidden" })
  await snap("agent-settings")
  await btn("Back to Agent").click()
  assert.equal(await input.inputValue(), "Keep my task")
  await input.fill("")
  await p.locator(".pick").click()
  await snap("picker")
  await opaque(".model-selector__popover")
  const modelMenu = p.locator(".model-selector__popover")
  await modelMenu.getByText("fixture", { exact: true }).click()
  if (!process.env.CHECK_FLINT) {
    await input.fill("Unsent task")
    await p.getByRole("button", { name: /^Context ·/ }).click()
    await p
      .locator(".contextPanel")
      .getByText(/131,072 tokens/)
      .waitFor()
    await btn("Change context length").click()
    const budget = p.getByLabel("Context length for fixture")
    await budget.fill("2m")
    assert.ok(await btn("Save").isDisabled())
    await budget.fill("256k")
    await btn("Save").click()
    await p.getByRole("button", { name: /^Context ·/ }).click()
    await p
      .locator(".contextPanel")
      .getByText(/262,144 tokens/)
      .waitFor()
    await btn("Close").click()
    await btn("Settings").click()
    assert.equal(await budget.inputValue(), "262144")
    await budget.fill("")
    await btn("Save").click()
    await simulateFlint([fullID])
    await checkModelLabel()
    assert.equal(await input.inputValue(), "Unsent task")
    await p.setViewportSize({ width: 390, height: 720 })
    await pick.click()
    const narrow = p.getByRole("option", { name: fullID, exact: true })
    await narrow.waitFor()
    assert.ok(
      await narrow
        .locator(".model-selector__item-name")
        .evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight &&
            el.clientHeight <= el.parentElement.clientHeight,
        ),
    )
    await p.keyboard.press("Escape")
    await p.setViewportSize({ width: 1080, height: 724 })
    await p.unroute("**/api/models")
    await input.fill("")
  }
  await btn("Access mode, Full access").waitFor()
  await btn("Explore project").waitFor()
  await btn("Run tests").waitFor()
  await p.locator(".pick").click()
  await modelMenu.getByText("Codex", { exact: true }).click()
  if (!process.env.CHECK_FLINT) {
    await p.waitForResponse((r) => r.url().endsWith("/api/models"))
    assert.equal(await pick.innerText(), "Codex")
  }
  const access = p.locator(".accessTrigger")
  await btn("Access mode, Full access").waitFor()
  assert.equal(await btn("Plan").count(), 0)
  await input.fill("Run with full access")
  await input.press("Enter")
  await p.getByText("full allowed", { exact: true }).waitFor()
  const replyLeft = async () => (await p.locator(".assistant .proseText").last().boundingBox()).x
  const left = await replyLeft()
  assert.equal(await p.locator(".assistant .log").count(), 0)
  await btn("Model details, account-default").click()
  await p.getByText(/unavailable was unavailable/).waitFor()
  assert.equal(await replyLeft(), left)
  await access.click()
  await opaque(".accessMenu")
  await snap("access-menu")
  const chooseAccess = async (label) => {
    await p.locator(".accessMenu [data-access]").filter({ hasText: label }).click()
    await btn("Access mode, " + label).waitFor()
  }
  await chooseAccess("Ask permission")
  await input.fill("Write a note")
  await input.press("Enter")
  await btn("Deny").waitFor()
  await p.getByText("Save notes.md?").waitFor()
  await snap("permission")
  await btn("Deny").click()
  await p.getByText("ask denied", { exact: true }).waitFor()
  const log = p.locator(".assistant .log").last()
  await log.locator("button").first().click()
  assert.equal(await replyLeft(), left)
  const body = await p.locator(".assistant .proseText").last().boundingBox()
  const logBox = await log.boundingBox()
  assert.ok(logBox.y + logBox.height <= body.y + 1)
  await log.locator("button").first().click()
  await access.click()
  await chooseAccess("Auto")
  await input.fill("Write a note again")
  await input.press("Enter")
  await btn("Allow").click()
  await p.getByText("auto allowed", { exact: true }).waitFor()
  await p.setViewportSize({ width: 340, height: 690 })
  await access.click()
  await snap("access-small")
  const bounds = await p.locator(".accessMenu").boundingBox()
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 340)
  await p.keyboard.press("Escape")
  await p.setViewportSize({ width: 1080, height: 724 })
  // Only new chats can switch folders. Existing chats show a read-only project.
  const sidebar = p.locator(".sideScroll .threadBtn")
  const titles = sidebar.locator(".threadTitle")
  const labels = sidebar.locator(".threadProject")
  const chatProject = p.locator(".top .chatProject")
  assert.deepEqual(await titles.allTextContents(), ["Run with full access"])
  assert.deepEqual(await labels.allTextContents(), [basename(tmp)])
  assert.equal(await chatProject.innerText(), basename(tmp))
  assert.equal(await switcher.count(), 0)
  assert.equal(await btn("Project changes").count(), 0)
  await p
    .locator(".side nav")
    .getByRole("button", { name: /^New chat/ })
    .click()
  await switcher.click()
  await p.locator(".projectOption").getByText(folder, { exact: true }).click()
  await second.waitFor()
  assert.equal(await p.locator(".assistant").count(), 0)
  await btn("Project changes").click()
  await p.getByText("No changes in this project.").waitFor()
  await snap("review")
  await btn("Close changes").click()
  await input.fill("Second chat")
  await input.press("Enter")
  await p.getByText("full allowed", { exact: true }).waitFor()
  await p.locator(".top .chatTitle").filter({ hasText: "Second chat" }).waitFor()
  assert.deepEqual(await titles.allTextContents(), ["Second chat", "Run with full access"])
  assert.deepEqual(await labels.allTextContents(), [folder, basename(tmp)])
  assert.equal(await chatProject.innerText(), folder)
  assert.equal(await second.count(), 0)
  assert.ok(await sidebar.first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await snap("agent-flat-chats")
  await p.setViewportSize({ width: 320, height: 560 })
  assert.ok(await p.locator(".agent .top").evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await p.setViewportSize({ width: 1080, height: 724 })
  await sidebar.filter({ hasText: "Run with full access" }).click()
  await chatProject.filter({ hasText: basename(tmp) }).waitFor()
  await btn("Access mode, Auto").waitFor()
  assert.equal(await btn("Project changes").count(), 0)
  await p.getByText("auto allowed", { exact: true }).waitFor()
  await p.reload()
  await sidebar.first().waitFor()
  assert.deepEqual(await titles.allTextContents(), ["Second chat", "Run with full access"])
  assert.deepEqual(await labels.allTextContents(), [folder, basename(tmp)])
  await p.keyboard.press("Control+k")
  await p.getByPlaceholder("Search chats and folders…").fill(folder)
  await p.locator(".searchRow").filter({ hasText: "Second chat" }).click()
  await p.locator(".top .chatTitle").filter({ hasText: "Second chat" }).waitFor()
  assert.equal(await chatProject.innerText(), folder)
  await p.keyboard.press("Control+n")
  await second.click()
  await p.getByRole("menuitem", { name: "Manage project" }).click()
  await p.locator(".path").waitFor()
  assert.ok((await p.locator(".path").innerText()).endsWith(folder))
  await btn("Close").click()
  if (!process.env.CHECK_FLINT) {
    await p.locator(".pick").click()
    await modelMenu.getByText("fixture", { exact: true }).click()
    await access.click()
    await chooseAccess("Ask permission")
    await input.fill("Fix addition and run the tests")
    await input.press("Enter")
    await p.getByText("Edit math.py?").waitFor()
    await p.locator(".permissionCard .plus").filter({ hasText: "return a + b" }).waitFor()
    await btn("Allow").click()
    await p.getByText("Fixed addition and checked the result.").waitFor()
    await p.locator(".log button").first().click()
    await p.getByText(/Edited math.py/).click()
    await p.locator(".toolDetail .minus").filter({ hasText: "return a - b" }).waitFor()
    await p.getByText("Command · Exit 0", { exact: true }).click()
    await p.locator(".toolDetail pre").filter({ hasText: "Addition tests passed" }).waitFor()
    await p.getByText("Read example.com", { exact: true }).click()
    const source = p.getByRole("link", { name: "Fixture docs" })
    await source.waitFor()
    assert.equal(await source.getAttribute("href"), "https://example.com/docs")
    await snap("agent-local-tools")
    await input.fill("/compact")
    await input.press("Enter")
    await p.locator(".contextSummary").getByText("Fixed addition in math.py. Tests passed.").waitFor()
    await snap("agent-context")
    await btn("Project memory").click()
    assert.match(await p.getByRole("textbox", { name: /^Learned facts/ }).inputValue(), /python3 check.py/)
    await p.getByLabel("Pinned notes").fill("Keep the public API stable.")
    await snap("agent-memory")
    await btn("Save notes").click()
    await p.locator(".contextPanel").waitFor({ state: "hidden" })
    assert.equal(await input.inputValue(), "")
    await input.fill("Next task")
    await p.getByRole("button", { name: /^Context ·/ }).click()
    await btn("Project memory").click()
    assert.equal(await p.getByLabel("Pinned notes").inputValue(), "Keep the public API stable.")
    await btn("Close dialog").click()
    assert.equal(await input.inputValue(), "Next task")
    await p.getByText("Fixed addition and checked the result.").waitFor()
  }
  await p.unroute("**/api/state")
  await p.setViewportSize({ width: 400, height: 730 })
  await open("chat")
  await snap("mobile")
  await p.setViewportSize({ width: 320, height: 560 })
  const fits = (el) => el.scrollWidth <= el.clientWidth + 1
  assert.ok(await p.locator(".startHeading").evaluate(fits))
  assert.ok(await p.locator(".startIdeas").evaluate((el) => el.clientHeight < 40))
  await btn("Explain").click()
  assert.match(await input.inputValue(), /^Explain/)
  await input.fill("One line of a long draft.\n".repeat(20))
  await p.waitForFunction(() => {
    const field = document.querySelector(".composer textarea")
    const toolbar = document.querySelector(".composer .prompt-input__toolbar")
    return (
      field.clientHeight === 168 &&
      field.scrollHeight > field.clientHeight &&
      field.getBoundingClientRect().bottom <= toolbar.getBoundingClientRect().top
    )
  })
  await input.fill("")
  assert.ok(await p.locator(".composer").evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await p.setViewportSize({ width: 400, height: 730 })
  if (process.env.CHECK_FLINT) {
    await p.locator(".pick").click()
    await snap("narrow-picker")
    await opaque(".model-selector__popover")
    await p.keyboard.press("Escape")
  }
  await btn("Show sidebar").click()
  await btn("Settings").click()
  await snap("settings-mobile")
  assert.ok(await p.locator(".settingsScroll").evaluate((el) => el.scrollWidth <= el.clientWidth))
  await p.keyboard.press("Escape")
  await input.waitFor()

  // Keep a response in flight until we have inspected its rendered Markdown.
  const prose = [
    "***",
    "",
    "### The Rain at Midnight",
    "",
    "The rain stopped at **midnight**. Three minutes later, *the doorbell rang*.",
    "",
    "She stood still. Through the frosted glass she could see an umbrella, open and dripping on the step, but no one beneath it.",
    "",
    "> Nobody was due until morning.",
    "",
    "- A silver key",
    "- A note with one word, `Stay`.",
  ].join("\n")
  const technical = [
    "| Name | Count |",
    "| --- | ---: |",
    "| Keys | 1 |",
    "",
    "```python",
    "def total(items):",
    "    return sum(items)",
    "```",
    "",
    "[Reference](https://example.com/guide) ![Sketch](https://example.com/hidden.png)",
    "[Blocked](javascript:alert(1))",
  ].join("\n")
  let done = false,
    version = 0
  const fixture = () => ({
    kind: "thread",
    id: "markdown-fixture",
    title: "A rainy night",
    updated: ++version,
    app: "chat",
    choice: { engine: "flint", model: "fixture" },
    messages: [
      { role: "user", text: "Tell a story." },
      {
        role: "assistant",
        status: done ? "done" : "running",
        text: prose + "\n\n" + (done ? technical : "The last line was **unfinished"),
      },
    ],
  })
  await p.route("**/api/state", (route) =>
    route.fulfill({
      json: { items: [fixture()], services: { flint: ["fixture"], router: false, agents: {} } },
    }),
  )
  await p.route("**/api/poll", (route) => route.fulfill({ json: fixture() }))
  await p.goto("about:blank")
  await p.setViewportSize({ width: 1080, height: 724 })
  await open("chat")
  await p.locator(".startHeading .pick").click()
  await opaque(".model-selector__popover")
  await p.keyboard.press("Escape")
  await p.getByText("A rainy night", { exact: true }).first().click()
  const reply = p.locator(".assistant [data-slot=markdown]")
  assert.equal(await p.locator(".startHeading, .startIdeas").count(), 0)
  await reply.locator("h3").waitFor()
  assert.equal(await reply.locator("h3").innerText(), "The Rain at Midnight")
  assert.equal(await reply.locator("hr").count(), 1)
  assert.equal(await reply.locator("strong").last().innerText(), "unfinished")
  assert.equal(await reply.locator("em").innerText(), "the doorbell rang")
  assert.equal(await reply.locator("li").count(), 2)
  assert.equal(await reply.locator("blockquote").count(), 1)
  assert.equal(await reply.locator("[data-slot=markdown-inline-code]").innerText(), "Stay")
  assert.equal(await btn("Copy reply").count(), 0)
  const paragraphs = await reply.locator("p").evaluateAll((ps) => ps.map((p) => p.getBoundingClientRect()))
  assert.ok(paragraphs[1].top - paragraphs[0].bottom > 8, "Paragraphs need breathing room")
  await snap("markdown-stream")
  await btn("Settings").click()
  done = true
  await p.locator(".assistant [data-slot=code-block]").waitFor({ state: "attached" })
  await btn("Back to Chat").click()
  await btn("Copy reply").waitFor()
  assert.equal(await reply.locator("h3").count(), 1)
  assert.equal(await reply.locator("table tbody tr").count(), 1)
  assert.equal(await reply.locator("a").count(), 1)
  assert.equal(await reply.locator("a").getAttribute("rel"), "noopener noreferrer")
  assert.equal(await reply.locator("img").count(), 0)
  await reply.locator("pre.shiki").waitFor()
  assert.match(await reply.locator("pre").innerText(), /return sum/)
  assert.equal(await reply.locator("[data-slot=code-block-copy-button]").count(), 1)
  await snap("markdown-code")
  await p.setViewportSize({ width: 400, height: 730 })
  await snap("markdown-mobile")
  assert.ok(await reply.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  // The native picker is absent from a regular browser.
  await p.unroute("**/api/state")
  await p.addInitScript(() => {
    window.webkit = {
      messageHandlers: {
        latent: {
          postMessage({ action }) {
            if (action === "folder") window.latentFolder("~/Work/a-project-with-a-long-folder-name")
          },
        },
      },
    }
  })
  await p.setViewportSize({ width: 1080, height: 724 })
  await open("agent")
  await p.keyboard.press("Control+o")
  const browse = btn("Browse for a folder")
  const path = p.getByLabel("Folder path")
  const submit = p.getByRole("dialog").getByRole("button", { name: "Open folder" })
  await path.waitFor()
  assert.ok(await submit.isDisabled())
  assert.ok(await path.evaluate((el) => el === document.activeElement))
  await snap("open-project")
  await path.fill("relative")
  await path.press("Enter")
  await p
    .getByRole("alert")
    .filter({ hasText: /full path/ })
    .waitFor()
  await browse.click()
  assert.match(await path.inputValue(), /^~\/Work\//)
  assert.equal(await path.getAttribute("aria-invalid"), "false")
  await checkPrimary(submit)
  await snap("open-project-selected")
  await p.setViewportSize({ width: 320, height: 560 })
  assert.ok(await p.locator(".projectInput").evaluate(fits))
  const fieldBox = await path.boundingBox()
  const browseBox = await browse.boundingBox()
  assert.ok(fieldBox.x + fieldBox.width < browseBox.x && Math.abs(fieldBox.y - browseBox.y) < 2)
  await p.keyboard.press("Escape")
  await p.setViewportSize({ width: 1080, height: 724 })
  assert.equal(await btn("Create project").count(), 0)
  assert.equal(await p.getByLabel("Project name").count(), 0)

  // Simulate an installed CSS-only update. Drafts and open dialogs must survive focus.
  await p.route("**/agent", async (route) => {
    if (route.request().isNavigationRequest()) return route.continue()
    const response = await route.fetch()
    const body = (await response.text()).replace(/\.css"/, '-next.css"')
    await route.fulfill({ response, body })
  })
  const activate = () => p.evaluate(() => window.dispatchEvent(new Event("focus")))
  await input.fill("Still drafting")
  await activate()
  await p.getByText("Update ready · ⌘R").waitFor()
  assert.equal(await input.inputValue(), "Still drafting")
  await input.fill("")
  await p.keyboard.press("Control+o")
  await path.fill("~/Work/draft")
  await Promise.all([p.waitForResponse((res) => res.url().endsWith("/agent")), activate()])
  await snap("project-update-pending")
  assert.equal(await path.inputValue(), "~/Work/draft")
  await btn("Cancel").click()
  await p.getByRole("dialog").waitFor({ state: "hidden" })
  await Promise.all([p.waitForEvent("framenavigated"), activate()])
  await p.getByText("Local runner").first().waitFor({ state: "attached" })
  assert.deepEqual(errors, [])
  console.log("UI smoke passed")
} finally {
  await browser?.close()
  test.kill()
  rmSync(tmp, { recursive: true, force: true })
}
