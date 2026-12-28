// Finds web addresses and file paths in terminal output. Whether a path really
// is a file is checked afterwards by the backend, so this can be generous.
export type FoundLink = {
  start: number // position in the text
  end: number
  url?: string
  path?: string
  line?: number // 1-based
  col?: number // 1-based
}

const URL_RE = /https?:\/\/[^\s"'<>`]+/g
// A run of characters that may be a path, then ":12", ":12:5", "(12,5)" or
// Python's '", line 12'.
const PATH_RE = /([^\s"'`()<>|,;:=]+)(?::(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\)|", line (\d+))?/g

export function findLinks(text: string): FoundLink[] {
  const out: FoundLink[] = []
  for (const m of text.matchAll(URL_RE)) {
    let url = m[0].replace(/[.,;:!?]+$/, '')
    // "(see https://example.com/a)": the bracket isn't part of the address.
    while (/[)\]}]$/.test(url) && !balanced(url)) url = url.slice(0, -1).replace(/[.,;:!?]+$/, '')
    out.push({ start: m.index, end: m.index + url.length, url })
  }
  const urls = [...out]
  for (const m of text.matchAll(PATH_RE)) {
    let start = m.index
    let path = m[1]
    if (path.startsWith('[') && !balanced(path)) {
      path = path.slice(1)
      start++
    }
    let end = m.index + m[0].length
    const line = m[2] ?? m[4] ?? m[6]
    if (!line) {
      path = path.replace(/[.!?]+$/, '')
      if (path.endsWith(']') && !balanced(path)) path = path.slice(0, -1)
      end = start + path.length
    }
    // "src/a.ts" or "a.ts", not plain words and numbers.
    if (path.length > 1000 || !/[\\/]|[^.]\.[A-Za-z]\w*$|^\.\w/.test(path) || !/\w/.test(path)) continue
    if (urls.some((u) => start < u.end && end > u.start)) continue
    out.push({ start, end, path, line: line ? Number(line) : undefined, col: num(m[3] ?? m[5]) })
  }
  return out
}

const num = (s: string | undefined) => (s ? Number(s) : undefined)

/** True if every closing bracket has an opening one, and the other way round. */
function balanced(s: string) {
  const count = (re: RegExp) => (s.match(re) ?? []).length
  return count(/\(/g) === count(/\)/g) && count(/\[/g) === count(/\]/g) && count(/\{/g) === count(/\}/g)
}
