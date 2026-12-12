import { Avatar } from "@heroui/react"
import BoringAvatar from "boring-avatars"
import { memo } from "react"
import type { Character } from "../../packages/protocol"

// Palette order is stored as character.color in existing libraries.
export const palettes = [
  { name: "Iris", colors: ["#7156ed", "#ffb6cb", "#4931a1", "#a6cbff", "#b583f7"] },
  { name: "Teal", colors: ["#16868f", "#9bf3d5", "#204e79", "#48d3cc", "#f5d699"] },
  { name: "Rose", colors: ["#df5d77", "#ffc383", "#a43971", "#ff9eae", "#ef775a"] },
  { name: "Blue", colors: ["#3978e9", "#ace7ff", "#3640a0", "#59bafa", "#b7a7ff"] },
  { name: "Sage", colors: ["#5e9b65", "#dbef9b", "#1c665b", "#8ad9a5", "#ffd59a"] },
]

export const Portrait = memo(function Portrait({
  character,
}: {
  character: Pick<Character, "title" | "color" | "portrait">
}) {
  const { title, color, portrait } = character
  const palette = palettes[color] ?? palettes[0]
  return (
    <Avatar aria-hidden="true" className="portrait" data-color={palette.name}>
      {portrait && <Avatar.Image src={portrait} alt="" />}
      <Avatar.Fallback>
        <BoringAvatar size={24} name={title.trim() || "Scenes"} variant="marble" colors={palette.colors} />
      </Avatar.Fallback>
    </Avatar>
  )
})
