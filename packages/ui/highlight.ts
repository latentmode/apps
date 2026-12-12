// A local, JS-only Shiki bundle for HeroUI CodeBlock. Keep the app's strict
// script policy and load grammars only for languages present in a reply.
import { createBundledHighlighter, createSingletonShorthands } from "shiki/core"
import { createJavaScriptRegexEngine } from "shiki/engine/javascript"

const javascript = () => import("@shikijs/langs/javascript")
const typescript = () => import("@shikijs/langs/typescript")
const python = () => import("@shikijs/langs/python")
const shell = () => import("@shikijs/langs/shellscript")
const yaml = () => import("@shikijs/langs/yaml")
const createHighlighter = createBundledHighlighter({
  engine: () => createJavaScriptRegexEngine({ forgiving: true }),
  themes: {
    "github-light": () => import("@shikijs/themes/github-light"),
    "github-dark": () => import("@shikijs/themes/github-dark"),
  },
  langs: {
    javascript,
    js: javascript,
    typescript,
    ts: typescript,
    python,
    py: python,
    shellscript: shell,
    bash: shell,
    sh: shell,
    shell,
    zsh: shell,
    yaml,
    yml: yaml,
    html: () => import("@shikijs/langs/html"),
    css: () => import("@shikijs/langs/css"),
    json: () => import("@shikijs/langs/json"),
    tsx: () => import("@shikijs/langs/tsx"),
    jsx: () => import("@shikijs/langs/jsx"),
    sql: () => import("@shikijs/langs/sql"),
    swift: () => import("@shikijs/langs/swift"),
    rust: () => import("@shikijs/langs/rust"),
    go: () => import("@shikijs/langs/go"),
    diff: () => import("@shikijs/langs/diff"),
  },
})
export const { codeToTokens } = createSingletonShorthands(createHighlighter)
