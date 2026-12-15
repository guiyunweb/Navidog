// Yield lazily so SET sql_mode can change how the next statement is scanned.
// Supports MySQL client DELIMITER directive (e.g. DELIMITER $$ ... END$$ DELIMITER ;).
export function* statements(input: string, noBackslash = () => false): Generator<string> {
  let delimiter = ';'
  let start = 0
  let content = false
  let i = 0

  while (i < input.length) {
    // Check for standalone DELIMITER directive at line start when no statement content yet
    if (!content) {
      const lineStart = i === 0 || input[i - 1] === '\n' || input[i - 1] === '\r'
      if (lineStart) {
        const rest = input.slice(i)
        const match = rest.match(/^[ \t]*DELIMITER[ \t]+([^\s\r\n]+)[^\r\n]*(?:\r?\n|$)/i)
        if (match) {
          delimiter = match[1]
          i += match[0].length
          start = i
          continue
        }
      }
    }

    if (delimiter.length > 0 && input.startsWith(delimiter, i)) {
      if (content) {
        const raw = input.slice(start, delimiter === ';' ? i + 1 : i).trim()
        if (raw) yield raw
      }
      i += delimiter.length
      start = i
      content = false
      continue
    }

    const c = input[i]
    const next = input[i + 1]
    if (c === '#' || (c === '-' && next === '-' && /\s/.test(input[i + 2] ?? ''))) {
      while (i + 1 < input.length && !/[\r\n]/.test(input[i + 1])) i++
      i++
      continue
    }
    if (c === '/' && next === '*') {
      // MySQL version comments can contain executable SQL.
      if (input[i + 2] === '!') content = true
      const end = input.indexOf('*/', i + 2)
      i = end < 0 ? input.length : end + 2
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      content = true
      while (++i < input.length) {
        if (input[i] === '\\' && c !== '`' && !noBackslash()) i++
        else if (input[i] === c) {
          if (input[i + 1] !== c) break
          i++
        }
      }
      i++
      continue
    }
    if (!/\s/.test(c)) content = true
    i++
  }

  if (content) {
    const tail = input.slice(start).trim()
    if (tail) yield tail
  }
}
