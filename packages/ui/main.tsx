import { createRoot } from "react-dom/client"
import App from "./App"
import { appIcon, scenes } from "./shared"
import "./styles.css"
import "../../apps/agent/agent.css"

document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href = appIcon
const root = createRoot(document.getElementById("root")!)
if (scenes) {
  void import("../../apps/scenes").then((library) => root.render(<App scenes={library} />))
} else {
  root.render(<App />)
}
