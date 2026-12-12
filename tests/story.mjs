import { chromium } from "playwright"
import { spawn } from "node:child_process"
import { mkdirSync } from "node:fs"
import assert from "node:assert/strict"
mkdirSync("build", { recursive: true })
const service = spawn(
  "bun",
  [
    "-e",
    `
import {serve} from "./apps/runner/http"
import {Library} from "./apps/runner/db"
import {Runner} from "./apps/runner/runner"
const token=crypto.randomUUID().replaceAll("-","").repeat(2)
const generate=async ({thread,text})=>{
 const mode=thread.messages.at(-1).writing?.mode
 if(!mode)return text("Old suggestion.")
 if(thread.messages.at(-2).text==="Bad edit")return text("Here is some extra prose.")
 await Bun.sleep(120)
 text(mode==="edit"?JSON.stringify({edits:[{find:"blue lantern",replace:"green lantern"},{find:"map",replace:"compass"}]}):
 mode==="selection"?"dusk":mode==="write"?"A new beginning.":"Then the fog rolled in.")
}
if(!process.env.STORY_LIVE){
 const flint=Bun.serve({hostname:"127.0.0.1",port:0,development:false,fetch:()=>Response.json({data:[{id:"Sample model"}]})})
 process.env.FLINT_PORT=String(flint.port)
 process.env.FLINT_API_KEY="test"
}
const runner=new Runner(new Library(":memory:"),process.env.STORY_LIVE?undefined:generate)
const server=serve(runner,token,process.env.LATENT_TEST_DIST||"./dist",0)
console.log(server.port,token)
`,
  ],
  { stdio: ["ignore", "pipe", "inherit"] },
)
const [port, key] = await new Promise((r) =>
  service.stdout.once("data", (data) => r(data.toString().trim().split(" "))),
)
const base = "http://127.0.0.1:" + port
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, headless: true })
  const p = await browser.newPage({ viewport: { width: 1100, height: 790 } })
  p.setDefaultTimeout(5000)
  const errors = []
  p.on("pageerror", (e) => {
    errors.push(e.message)
    console.error(e.message.slice(0, 170))
  })
  const api = async (action, data = {}) => {
    const res = await fetch(base + "/api/" + action, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
    assert.equal(res.status, 200)
    return res.json()
  }
  const btn = (name) => p.getByRole("button", { name, exact: true })
  const snap = async (name) => {
    await p.waitForTimeout(210)
    await p.screenshot({ path: "build/" + name + ".png" })
  }
  const before =
    "The ferry arrived at noon.\n\nA blue lantern swung over the door. No one spoke.\n\nInside lay a map."
  const changed = before.replace("blue", "green").replace("map", "compass")
  const story = await api("save", {
    kind: "story",
    id: "",
    updated: 0,
    title: "The last ferry",
    notes: "",
    cast: [],
    text: "",
  })
  const saved = await api("save", { ...story, text: before })
  await p.goto(base + "/scenes#ticket=" + (await api("ticket")).key)
  const manuscript = p.getByLabel("Manuscript", { exact: true })
  const prompt = p.getByLabel("Story instruction")
  const open = async () => {
    await p.locator(".gallery").getByText(story.title, { exact: true }).click()
  }
  const send = async (text) => {
    await prompt.fill(text)
    await prompt.press("Enter")
  }
  await open()
  await manuscript.waitFor()
  assert.equal(await manuscript.inputValue(), before)
  await snap("edit-start")
  await send("Change blue to green and map to compass. Leave everything else unchanged.")
  await btn("Apply changes").waitFor({ timeout: 30000 })
  await snap("edit-preview")
  assert.equal((await api("revisions", { id: story.id })).length, 2)
  assert.match(await p.locator(".diffText").innerText(), /green/)
  await btn("Next change").click()
  await p.getByText("2 of 2", { exact: true }).waitFor()
  await btn("Previous change").click()
  await btn("Apply changes").click()
  await manuscript.waitFor()
  assert.equal(await manuscript.inputValue(), changed)
  await p.locator(".highlightLayer mark:not(.deletion)").first().waitFor()
  await snap("edit-highlight")
  await p.locator(".highlightLayer").waitFor({ state: "detached", timeout: 6000 })
  assert.equal(await manuscript.inputValue(), changed)
  if (!process.env.STORY_LIVE) {
    await manuscript.focus()
    await manuscript.evaluate((field) =>
      field.setSelectionRange(field.value.indexOf("noon"), field.value.indexOf("noon") + 4),
    )
    await btn("Selection").waitFor()
    await send("Move the arrival later.")
    await btn("Apply changes").click()
    await manuscript.waitFor()
    const revised = changed.replace("noon", "dusk")
    assert.equal(await manuscript.inputValue(), revised)
    await p.getByText("Continue", { exact: true }).click()
    await send("A little fog")
    await btn("Append").click()
    await manuscript.waitFor()
    assert.equal(await manuscript.inputValue(), revised + "\n\nThen the fog rolled in.")
    await btn("Undo change").click()
    await p.waitForFunction(
      (expected) => document.querySelector(".paperStack textarea")?.value === expected,
      revised,
    )
    assert.equal(await manuscript.inputValue(), revised)
    await manuscript.fill(revised + " End.")
    await p.getByText(/words · Saved/).waitFor()
  }
  await p.reload()
  await open()
  await btn("Version history").click()
  const revisions = await api("revisions", { id: saved.id })
  assert.equal(revisions.length, process.env.STORY_LIVE ? 3 : 7)
  await p.locator(".versionList button").first().waitFor()
  await p.locator(".versionList button").filter({ hasText: "Manuscript edit" }).click()
  await p.locator(".diffText ins").first().waitFor()
  await snap("revision-history")
  await p.getByText("Version", { exact: true }).click()
  assert.equal(await p.locator(".diffText").innerText(), changed)
  await p.getByText("Changes", { exact: true }).click()
  await p.setViewportSize({ width: 400, height: 720 })
  await snap("revision-mobile")
  await p.getByLabel("Choose version").selectOption(String(saved.updated))
  await p.locator(".diffText").filter({ hasText: "blue" }).waitFor()
  await btn("Restore version").click()
  await manuscript.waitFor()
  assert.equal(await manuscript.inputValue(), before)
  assert.equal((await api("revisions", { id: saved.id })).length, revisions.length + 1)
  await snap("edit-mobile")
  assert.ok(await p.locator(".page").evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  if (!process.env.STORY_LIVE) {
    await send("Bad edit")
    await p.getByRole("alert").filter({ hasText: "didn’t return an edit" }).waitFor()
    assert.equal(await manuscript.inputValue(), before)
    assert.equal(await btn("Append").count(), 0)
    await btn("Edit request").click()
    assert.equal(await prompt.inputValue(), "Bad edit")
    await send("Change the lantern and the map")
    await btn("Discard").click()
    assert.equal(await manuscript.inputValue(), before)
    assert.equal((await api("revisions", { id: saved.id })).length, revisions.length + 1)
    const legacy = await api("save", {
      ...story,
      id: "",
      title: "An older story",
      text: before + "\n\nOld suggestion.",
    })
    await api("send", {
      app: "scenes",
      prompt: "An older request",
      story: legacy.id,
      choice: { engine: "flint", model: "Sample model" },
    })
    await p.reload()
    await p.locator(".gallery").getByText(legacy.title, { exact: true }).click()
    await btn("Previous suggestion").click()
    await btn("Undo last append").click()
    await p.waitForFunction(
      (expected) => document.querySelector(".paperStack textarea")?.value === expected,
      before,
    )
    assert.equal((await api("revisions", { id: legacy.id })).length, 2)
    for (const title of ["Mira Vale", "Ada Finch", "Eli Mercer", "Theo Finch", "June North"]) {
      await api("save", {
        kind: "character",
        id: "",
        updated: 0,
        title,
        color: 0,
        portrait: "",
        bio: "",
        voice: "",
        scenario: "",
        greeting: "",
      })
    }
    await p.reload()
    await open()
    await btn("Cast & continuity").click()
    const search = p.getByRole("searchbox", { name: "Search characters" })
    const checked = (name) => p.getByRole("checkbox", { name }).isChecked()
    await p.getByRole("group", { name: "Characters" }).getByText("Mira Vale", { exact: true }).click()
    await search.fill("FINCH")
    await btn("Select matches").click()
    assert.ok((await checked("Ada Finch")) && (await checked("Theo Finch")))
    await btn("Clear matches").click()
    await search.fill("")
    assert.ok(await checked("Mira Vale"))
    assert.ok(!(await checked("Theo Finch")))
    await btn("Done").click()
  }
  assert.deepEqual(errors, [])
  console.log("Scenes checks passed", process.env.STORY_LIVE ? "with live Flint" : "with deterministic edits")
} finally {
  await browser?.close()
  service.kill()
}
