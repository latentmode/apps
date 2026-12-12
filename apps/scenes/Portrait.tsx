import { Avatar } from "@heroui/react"
import { UserRound } from "lucide-react"
import type { Character } from "../../packages/protocol"

export const colors = ["Iris", "Teal", "Rose", "Blue", "Sage"]
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

function initials(name: string) {
  const words = name.trim().split(/\s+/)
  return (words.length > 1 ? [words[0], words.at(-1)!] : words)
    .map((word) => graphemes.segment(word).containing(0)?.segment ?? "")
    .join("")
    .toLocaleUpperCase()
}

export function Portrait({ character }: { character: Pick<Character, "title" | "color" | "portrait"> }) {
  const { title, color, portrait } = character
  return (
    <Avatar aria-hidden="true" className="portrait" data-color={colors[color] || colors[0]}>
      {portrait && <Avatar.Image src={portrait} alt="" />}
      <Avatar.Fallback>{initials(title) || <UserRound size={17} />}</Avatar.Fallback>
    </Avatar>
  )
}
