import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
export default defineConfig({
  resolve: {
    alias: [
      { find: /^shiki$/, replacement: fileURLToPath(new URL("./packages/ui/highlight.ts", import.meta.url)) },
    ],
  },
  plugins: [react(), tailwindcss()],
  server: { host: "127.0.0.1", strictPort: true },
  preview: { host: "127.0.0.1", strictPort: true },
  build: { target: "safari17", outDir: "dist" },
})
