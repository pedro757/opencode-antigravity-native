type Line = { text: string; sign: " " | "-" | "+" }

const contextLines = 3
// Bound the cost of opening history containing a complete rewrite of a large file.
const maxComparisons = 1_000_000

function compareLines(before: string[], after: string[]): Line[] {
  let start = 0
  let oldEnd = before.length
  let newEnd = after.length
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--
    newEnd--
  }

  const lines: Line[] = before.slice(0, start).map((text) => ({ text, sign: " " }))
  const rows = oldEnd - start
  const columns = newEnd - start
  if (rows && columns && rows * columns <= maxComparisons) {
    // The longest common subsequence keeps unchanged lines between separate edits.
    const stride = columns + 1
    const lengths = new Uint32Array((rows + 1) * stride)
    for (let row = rows - 1; row >= 0; row--) {
      for (let column = columns - 1; column >= 0; column--) {
        const index = row * stride + column
        lengths[index] = before[start + row] === after[start + column]
          ? 1 + lengths[index + stride + 1]
          : Math.max(lengths[index + stride], lengths[index + 1])
      }
    }
    let row = 0
    let column = 0
    while (row < rows || column < columns) {
      const index = row * stride + column
      if (row < rows && column < columns && before[start + row] === after[start + column]) {
        lines.push({ text: before[start + row], sign: " " })
        row++
        column++
      } else if (row < rows && (column === columns || lengths[index + stride] >= lengths[index + 1])) {
        lines.push({ text: before[start + row], sign: "-" })
        row++
      } else {
        lines.push({ text: after[start + column], sign: "+" })
        column++
      }
    }
  } else {
    for (let index = start; index < oldEnd; index++) lines.push({ text: before[index], sign: "-" })
    for (let index = start; index < newEnd; index++) lines.push({ text: after[index], sign: "+" })
  }
  for (let index = oldEnd; index < before.length; index++) lines.push({ text: before[index], sign: " " })
  return lines
}

function unifiedPatch(path: string, before: string, after: string) {
  const split = (value: string) => value.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const lines = compareLines(split(before), split(after))
  const ranges: Array<{ start: number; end: number }> = []
  let additions = 0
  let deletions = 0
  lines.forEach(({ sign }, index) => {
    if (sign === " ") return
    if (sign === "+") additions++
    else deletions++
    const start = Math.max(0, index - contextLines)
    const end = Math.min(lines.length, index + contextLines + 1)
    const previous = ranges.at(-1)
    if (previous && start <= previous.end) previous.end = end
    else ranges.push({ start, end })
  })
  if (!ranges.length) return

  const label = path.replace(/[\r\n\t]/g, " ")
  const patch = [`--- ${label}\n+++ ${label}\n`]
  let oldOffset = 0
  let newOffset = 0
  let index = 0
  for (const range of ranges) {
    // Lines skipped between hunks are unchanged.
    oldOffset += range.start - index
    newOffset += range.start - index
    let oldCount = 0
    let newCount = 0
    const body: string[] = []
    for (index = range.start; index < range.end; index++) {
      const { text, sign } = lines[index]
      if (sign !== "+") oldCount++
      if (sign !== "-") newCount++
      body.push(sign + text)
      if (!text.endsWith("\n")) body.push("\n\\ No newline at end of file\n")
    }
    const oldStart = oldCount ? oldOffset + 1 : oldOffset
    const newStart = newCount ? newOffset + 1 : newOffset
    patch.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n`)
    patch.push(body.join(""))
    oldOffset += oldCount
    newOffset += newCount
  }
  return { patch: patch.join(""), additions, deletions }
}

/** ACP diffs are persisted in the provider-executed tool result's JSON text. */
export function editFiles(result: string) {
  let blocks: unknown
  try {
    blocks = JSON.parse(result)?.content
  } catch {
    return []
  }
  if (!Array.isArray(blocks)) return []
  return blocks.flatMap((block: { type?: unknown; path?: unknown; oldText?: unknown; newText?: unknown } | null) => {
    if (block?.type !== "diff" || typeof block.path !== "string" || !block.path ||
      typeof block.newText !== "string" || (block.oldText != null && typeof block.oldText !== "string")) return []
    const change = unifiedPatch(block.path, block.oldText ?? "", block.newText)
    return change ? [{ file: block.path, type: block.oldText == null ? "add" : "update", ...change }] : []
  })
}
