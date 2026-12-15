// Yield lazily so SET sql_mode can change how the next statement is scanned.
export function* statements(input: string, noBackslash = () => false): Generator<string> {
  let start = 0
  let content = false
  for (let i = 0; i < input.length; i++) {
    const c = input[i]
    const next = input[i + 1]
    if (c === ';') {
      if (content) yield input.slice(start, i + 1).trim()
      start = i + 1
      content = false
    } else if (c === '#' || (c === '-' && next === '-' && /\s/.test(input[i + 2]))) {
      while (i + 1 < input.length && !/[\r\n]/.test(input[i + 1])) i++
    } else if (c === '/' && next === '*') {
      // MySQL version comments can contain executable SQL.
      if (input[i + 2] === '!') content = true
      const end = input.indexOf('*/', i + 2)
      i = end < 0 ? input.length : end + 1
    } else if (c === "'" || c === '"' || c === '`') {
      content = true
      while (++i < input.length) {
        if (input[i] === '\\' && c !== '`' && !noBackslash()) i++
        else if (input[i] === c) {
          if (input[i + 1] !== c) break
          i++
        }
      }
    } else if (!/\s/.test(c)) content = true
  }
  if (content) yield input.slice(start).trim()
}
