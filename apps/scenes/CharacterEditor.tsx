import { useState } from "react"
import { Button, Modal } from "@heroui/react"
import { Upload } from "lucide-react"
import { Dialog, Field, type Editor } from "../../packages/ui/shared"
import type { Character } from "../../packages/protocol"
import { palettes, Portrait } from "./Portrait"

export const blank: Character = {
  kind: "character",
  id: "",
  updated: 0,
  title: "",
  color: 0,
  portrait: "",
  bio: "",
  scenario: "",
  greeting: "",
  voice: "",
}
export const inspirations: Character[] = [
  {
    ...blank,
    title: "Mira Vale",
    bio: "A cartographer who maps islands that appear only in dreams. She is precise about distance and evasive about her past.",
    voice: "Observant and quietly funny. Ask one question at a time.",
    scenario: "A map shop just before closing, on the day the coastline changes.",
    greeting: "That island you circled? It wasn't on the map this morning. Did you sleep on the train?",
  },
  {
    ...blank,
    title: "Eli Mercer",
    color: 1,
    bio: "A field recorder in an abandoned coastal observatory, gathering sounds for a pirate radio show.",
    voice: "Dry, spare, never explains a joke.",
    scenario: "A stranger has just picked up his transmission.",
    greeting: "If you can hear this, tell me what time it is where you are. My clocks stopped at six.",
  },
  {
    ...blank,
    title: "Ada Finch",
    color: 2,
    bio: "An art detective with a soft spot for forgers. She values curiosity over certainty.",
    voice: "Quick, conspiratorial, fond of specific details.",
    scenario: "An auction house in the last minutes before the doors open.",
    greeting:
      "Have a look at the cat in that painting. Now look at the photograph in the catalogue. Count the paws.",
  },
]

export function CharacterEditor({
  initial,
  close,
  save,
  notify,
  done,
  remove,
}: { initial: Character; close: () => void; done: (c: Character) => void } & Editor) {
  const [c, set] = useState(initial)
  const [error, fail] = useState("")
  const [busy, lock] = useState(false)
  const edit = (v: Partial<Character>) => set((x) => ({ ...x, ...v }))
  async function upload(file: File) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 8e6)
      return fail("Choose a PNG, JPEG or WebP under 8 MB.")
    try {
      const img = await createImageBitmap(file)
      const canvas = document.createElement("canvas")
      canvas.width = 512
      canvas.height = 320
      const scale = Math.max(512 / img.width, 320 / img.height)
      canvas
        .getContext("2d")!
        .drawImage(
          img,
          (512 - img.width * scale) / 2,
          (320 - img.height * scale) / 2,
          img.width * scale,
          img.height * scale,
        )
      img.close()
      edit({ portrait: canvas.toDataURL("image/jpeg", 0.88) })
      fail("")
    } catch {
      fail("This image couldn't be opened.")
    }
  }
  const fields = (
    field: "title" | "bio" | "voice" | "scenario" | "greeting",
    title: string,
    hint: string,
    rows?: number,
  ) => (
    <Field
      title={title}
      value={c[field]}
      set={(t) => edit({ [field]: t })}
      hint={hint}
      rows={rows}
      required={field === "title"}
      auto={field === "title"}
      limit={field === "title" ? 130 : 5000}
    />
  )
  return (
    <Dialog title={c.id ? "Edit character" : "New character"} close={close} wide>
      <form
        className="formBody"
        onSubmit={async (e) => {
          e.preventDefault()
          lock(true)
          try {
            const saved = await save(c)
            done(saved)
            notify(c.id ? "Character saved" : "Character created")
          } catch (e) {
            fail(String(e))
          } finally {
            lock(false)
          }
        }}
      >
        <Modal.Body className="gap-4">
          <div className="choices">
            <Portrait character={c} />
            {palettes.map(({ name: color }, i) => (
              <button
                key={i}
                type="button"
                className="portraitChoice"
                data-color={color}
                aria-label={color + " marble"}
                title={color + " marble"}
                aria-pressed={c.color === i && !c.portrait}
                onClick={() => {
                  edit({ portrait: "", color: i })
                  fail("")
                }}
              >
                <Portrait character={{ title: c.title, color: i, portrait: "" }} />
              </button>
            ))}
            <label className="upload" title="Upload portrait">
              <Upload size={15} /> <span>{c.portrait ? "Replace portrait" : "Upload portrait"}</span>
              <input
                aria-label="Upload portrait"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ""
                  if (file) void upload(file)
                }}
              />
            </label>
          </div>
          {fields("title", "Name", "What do people call them?")}
          {fields("bio", "Personality & background", "Who are they? What do they want?", 3)}
          {fields("voice", "Voice", "A sample line, speech patterns, or tone", 2)}
          {fields("scenario", "Scene", "Where does the conversation begin?", 2)}
          {fields("greeting", "Opening line", "Their first message to you", 2)}
          {error && <p className="error">{error}</p>}
        </Modal.Body>
        <Modal.Footer>
          {c.id && (
            <>
              <Button
                type="button"
                variant="danger-soft"
                onPress={() => {
                  close()
                  remove(c)
                }}
              >
                Delete
              </Button>
              <span className="space" />
            </>
          )}
          <Button type="button" variant="ghost" onPress={close}>
            Cancel
          </Button>
          <Button type="submit" isDisabled={!c.title.trim() || busy}>
            {c.id ? "Save changes" : "Create character"}
          </Button>
        </Modal.Footer>
      </form>
    </Dialog>
  )
}
