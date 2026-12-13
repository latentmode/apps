import { mkdirSync } from "node:fs"
mkdirSync("build", { recursive: true })
const compile = Bun.spawnSync(
  [
    "swiftc",
    "-parse-as-library",
    "-swift-version",
    "5",
    "native/WebViewConfiguration.swift",
    "native/ImagePaste.swift",
    "native/Browser.swift",
    "native/BrowserTabs.swift",
    "native/AgentBrowser.swift",
    "native/Updater.swift",
    "tests/BrowserCheck.swift",
    "-o",
    "build/BrowserCheck",
  ],
  { stderr: "inherit" },
)
if (compile.exitCode !== 0) process.exit(1)
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    if (new URL(req.url).pathname === "/api/missing") return new Response("not found", { status: 404 })
    return new Response(
      '<!doctype html><title>Fixture</title><h1>Demo</h1><input name="q" placeholder="Type"><p id="result"></p><button id="apply">Apply</button><script>const p=document.querySelector("p");p.textContent="ready";const inp=document.querySelector("input");inp.addEventListener("keydown",e=>{if(e.key==="Enter")p.textContent="enter:"+inp.value});document.querySelector("button").onclick=()=>{p.textContent=inp.value;console.error("demo-err-42");fetch("/api/missing?token=secret123")};</script>',
      { headers: { "Content-Type": "text/html" } },
    )
  },
})
try {
  const check = Bun.spawn(["build/BrowserCheck", server.url.href], {
    stdout: "inherit",
    stderr: "inherit",
    timeout: 30000,
  })
  process.exitCode = await check.exited
} finally {
  server.stop(true)
}
