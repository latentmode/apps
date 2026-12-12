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
  fetch: () =>
    new Response(
      '<!doctype html><title>Fixture</title><input><p id="result"></p><button>Apply</button><script>const p=document.querySelector("p");p.textContent="ready";document.querySelector("button").onclick=()=>p.textContent=document.querySelector("input").value;</script>',
      { headers: { "Content-Type": "text/html" } },
    ),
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
