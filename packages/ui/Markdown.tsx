import { Markdown as HeroMarkdown, type MarkdownProps } from "@heroui-pro/react/markdown"
import { memo } from "react"
import remend from "remend"
import { native } from "./shared"

// A stable overrides object lets HeroUI reuse unchanged blocks between tokens.
// Replies cannot fetch tracking images or navigate the trusted app frame.
const components: MarkdownProps["components"] = {
  img: ({ alt }) => <span>{alt}</span>,
  a: ({ href, children }) =>
    href && /^https?:\/\//i.test(href) ? (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          if (native) {
            event.preventDefault()
            native.postMessage({ action: "browser", url: href })
          }
        }}
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  table: ({ children }) => (
    <div className="tableScroll">
      <table>{children}</table>
    </div>
  ),
}

function Markdown({ text, streaming }: { text: string; streaming: boolean }) {
  // Repair only the visible partial answer. History, edits and Copy use the exact response.
  const visible = streaming ? remend(text, { linkMode: "text-only" }) : text
  return (
    <HeroMarkdown className="proseText" components={components}>
      {visible}
    </HeroMarkdown>
  )
}

export default memo(Markdown)
