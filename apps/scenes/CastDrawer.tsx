import { useState } from "react"
import { Button, Checkbox, Drawer, SearchField, TextArea } from "@heroui/react"
import { BookOpen, Check, Maximize2, Minimize2, UserPlus, Users } from "lucide-react"
import type { Character, Story } from "../../packages/protocol"
import { IconButton, type Editor } from "../../packages/ui/shared"
import { blank, CharacterEditor } from "./CharacterEditor"
import { Portrait } from "./Portrait"
import "./cast.css"

type Props = Editor & {
  characters: Character[]
  story: Story
  status: string
  change: (patch: Partial<Story>) => void
}

export function CastDrawer({ disabled, ...props }: Props & { disabled: boolean }) {
  return (
    <Drawer>
      <Button variant="ghost" size="sm" aria-label="Cast & continuity" isDisabled={disabled}>
        <Users />
        <span>Cast &amp; continuity</span>
        {props.story.cast.length > 0 && <span className="castCount">{props.story.cast.length}</span>}
      </Button>
      <Drawer.Backdrop className="castBackdrop">
        <Drawer.Content placement="right">
          <Drawer.Dialog className="castDrawer" aria-label="Cast & continuity">
            <Controls {...props} />
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </Drawer>
  )
}

const limit = 30000

function Controls({ story, characters, status, change, save, remove, notify }: Props) {
  const [query, search] = useState("")
  const [creating, create] = useState(false)
  const [expanded, expand] = useState(false)
  const term = query.trim().toLocaleLowerCase()
  const visible = term ? characters.filter((c) => c.title.toLocaleLowerCase().includes(term)) : characters
  const selected = new Set(story.cast)
  const all = visible.every((c) => selected.has(c.id))
  function choose(people: Character[], include: boolean) {
    const next = new Set(story.cast)
    for (const person of people) {
      if (include) next.add(person.id)
      else next.delete(person.id)
    }
    change({ cast: [...next] })
  }
  return (
    <>
      <Drawer.CloseTrigger aria-label="Close cast and continuity" />
      <Drawer.Header className="castHeader">
        <Drawer.Heading>Cast &amp; continuity</Drawer.Heading>
        <div className="row sub">
          <BookOpen size={14} />
          <span className="ellipsis">{story.title || "Untitled story"}</span>
        </div>
      </Drawer.Header>
      <Drawer.Body className="castBody">
        {!expanded && (
          <section aria-label="Cast">
            <div className="castHeading">
              <h3>Characters</h3>
              <span className="meta">
                {characters.length > 0 && `${selected.size} of ${characters.length} selected`}
              </span>
              {visible.length > 0 && characters.length > 1 && (
                <Button size="sm" variant="ghost" className="castBulk" onPress={() => choose(visible, !all)}>
                  {term ? (all ? "Clear matches" : "Select matches") : all ? "Clear all" : "Select all"}
                </Button>
              )}
            </div>
            {(characters.length > 3 || query.length > 0) && (
              <SearchField
                aria-label="Search characters"
                value={query}
                onChange={search}
                className="castSearch"
              >
                <SearchField.Group>
                  <SearchField.SearchIcon />
                  <SearchField.Input placeholder="Search characters…" />
                  <SearchField.ClearButton />
                </SearchField.Group>
              </SearchField>
            )}
            <div className="castList" role="group" aria-label="Characters">
              {visible.map((person) => (
                <Checkbox
                  key={person.id}
                  aria-label={person.title}
                  className="castOption"
                  isSelected={selected.has(person.id)}
                  onChange={(include) => choose([person], include)}
                >
                  <Checkbox.Content>
                    <Portrait character={person} />
                    <span className="grow">
                      <strong className="ellipsis">{person.title}</strong>
                      <small className="ellipsis">{person.bio || person.scenario || person.greeting}</small>
                    </span>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                  </Checkbox.Content>
                </Checkbox>
              ))}
              {!visible.length && (
                <p className="sub">
                  {term
                    ? "No characters match your search."
                    : "Create a character to include their profile in this story."}
                </p>
              )}
            </div>
            <Button className="castCreate" variant="ghost" size="sm" onPress={() => create(true)}>
              <UserPlus size={15} /> New character
            </Button>
          </section>
        )}
        <section className="castNotes">
          <div className="castHeading">
            <label htmlFor="continuity">Continuity notes</label>
            <span className="meta">
              {story.notes.length.toLocaleString()} / {limit.toLocaleString()}
            </span>
            <IconButton label={expanded ? "Show cast" : "Expand notes"} onPress={() => expand(!expanded)}>
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          </div>
          <TextArea
            id="continuity"
            value={story.notes}
            maxLength={limit}
            onChange={(e) => change({ notes: e.currentTarget.value })}
            placeholder="Keep track of names, dates, places and details that should stay consistent…"
          />
          <p className="meta">Each request sends your draft, selected profiles and notes to the model.</p>
        </section>
      </Drawer.Body>
      <Drawer.Footer className="castFooter">
        <span className="row meta" role="status">
          {status === "Saved" && <Check size={15} />}
          {status}
        </span>
        <Button size="sm" slot="close">
          Done
        </Button>
      </Drawer.Footer>
      {creating && (
        <CharacterEditor
          initial={blank}
          save={save}
          remove={remove}
          notify={notify}
          close={() => create(false)}
          done={(person) => {
            choose([person], true)
            search("")
            create(false)
          }}
        />
      )}
    </>
  )
}
