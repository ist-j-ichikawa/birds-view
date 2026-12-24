// How much room a string takes in the pane, counted the way a terminal lays text out. No engine calls here.

// Code points a terminal draws two cells wide: Hangul, CJK and kana, full-width forms and most emoji.
const WIDE = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1faff],
  [0x20000, 0x3fffd],
] as const

// Plain loops, no destructuring or callbacks: a mod's code runs without a JIT, and this runs per character per draw.
const cellsOf = (cp: number) => {
  if (cp < WIDE[0][0]) return 1
  for (let i = 0; i < WIDE.length; i++) if (cp >= WIDE[i]![0] && cp <= WIDE[i]![1]) return 2

  return 1
}

/** Each character's cells, in order. */
const cellsEach = (text: string) => {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i) ?? 0
    if (cp > 0xffff) i++
    out.push(cellsOf(cp))
  }

  return out
}

/** The cells `text` takes on one row. */
export const widthOf = (text: string) => {
  let n = 0
  for (const c of cellsEach(text)) n += c

  return n
}

/**
 * The rows `text` wraps into at `width` cells: at spaces, and a word that doesn't fit the room left goes to
 * the next row, broken at each row's end when it is wider than a row (a run of Japanese). It errs toward more rows.
 */
export const rowsOf = (text: string, width: number) => {
  if (width <= 0) return Number.POSITIVE_INFINITY
  let rows = 1
  let used = 0
  for (const word of text.split(/\s+/)) {
    if (word === '') continue
    const cells = cellsEach(word)
    let w = 0
    for (const c of cells) w += c
    const end = (used === 0 ? 0 : used + 1) + w
    if (end <= width) {
      used = end
      continue
    }
    if (used > 0) rows += 1
    used = 0
    for (const c of cells) {
      if (used + c > width) {
        rows += 1
        used = 0
      }
      used += c
    }
  }

  return rows
}
