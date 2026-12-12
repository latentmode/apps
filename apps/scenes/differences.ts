import { diffWordsWithSpace, diffLines } from "diff"

export type Part = { value: string; added?: boolean; removed?: boolean }
export function differences(before: string, after: string): Part[] {
  if (before === after) return [{ value: after }]
  if (!before) return [{ added: true, value: after }]
  if (!after) return [{ removed: true, value: before }]
  // Bound the work for unrelated drafts. For long documents compare lines
  // first, then refine just the changed passages at word boundaries.
  const rows = diffLines(before, after, { timeout: 50, maxEditLength: 500 }) ?? [
    { removed: true, value: before },
    { added: true, value: after },
  ]
  const parts: Part[] = []
  const deadline = Date.now() + 75
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i],
      b = rows[i + 1]
    if (a.removed && b?.added && Date.now() < deadline && a.value.length + b.value.length < 120000) {
      const refined = diffWordsWithSpace(a.value, b.value, {
        timeout: Math.max(1, deadline - Date.now()),
        maxEditLength: 800,
      })
      parts.push(...(refined ?? [a, b]))
      i++
    } else parts.push(a)
  }
  return parts
}
