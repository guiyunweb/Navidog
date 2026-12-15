import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type { Connection, HistoryEntry, HistoryFilter } from '../../shared/api'

export class Store {
  private db: DatabaseSync

  constructor(directory: string) {
    this.db = new DatabaseSync(join(directory, 'navidog.db'))
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS connections (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, path TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY, time TEXT NOT NULL, connection TEXT NOT NULL,
        database TEXT NOT NULL, source TEXT NOT NULL, sql TEXT NOT NULL,
        ms REAL NOT NULL, rowCount INTEGER NOT NULL, success INTEGER NOT NULL, error TEXT
      );
    `)
  }

  close(): void {
    this.db.close()
  }

  connections(): Connection[] {
    return this.db.prepare('SELECT * FROM connections ORDER BY id').all() as unknown as Connection[]
  }

  add(name: string, path: string): Connection {
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO connections(name, path) VALUES (?, ?)')
      .run(name, path)
    return { id: Number(lastInsertRowid), name, path }
  }

  record(entry: Omit<HistoryEntry, 'id'>): void {
    this.db
      .prepare(
        `INSERT INTO history(time, connection, database, source, sql, ms, rowCount, success, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.time,
        entry.connection,
        entry.database,
        entry.source,
        entry.sql,
        entry.ms,
        entry.rowCount,
        Number(entry.success),
        entry.error
      )
  }

  history(filter: HistoryFilter = {}): HistoryEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM history
      WHERE ($success IS NULL OR success = $success)
      AND ($connection IS NULL OR connection = $connection)
      AND instr(lower(sql || ' ' || connection || ' ' || ifnull(error, '')), lower($search)) > 0
      ORDER BY id DESC`
      )
      .all({
        $success: filter.success === undefined ? null : Number(filter.success),
        $connection: filter.connection ?? null,
        $search: filter.search ?? ''
      })
    return rows.map((row) => ({ ...row, success: Boolean(row.success) }) as HistoryEntry)
  }
}

function comment(text: string): string {
  return text
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map((line) => '-- ' + line)
    .join('\n')
}

// Make a successful statement safe to concatenate with the next one: close a block
// comment SQLite tolerated at end of input, and terminate on its own line when the
// last real token is not ";" (a ";" inside a trailing -- comment does not count).
function terminate(sql: string): string {
  const tokens =
    /--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|`(?:``|[^`])*(?:`|$)|\[[^\]]*(?:\]|$)|;|[^\s'"`[;/-]+|./g
  let last = ''
  let openBlock = false
  for (const [token] of sql.matchAll(tokens)) {
    if (token.startsWith('--')) continue
    if (token.startsWith('/*')) {
      openBlock = !token.endsWith('*/') || token.length < 4
      continue
    }
    if (token.trim()) last = token
  }
  let out = sql
  if (openBlock) out += ' */'
  if (last !== ';') out += '\n;'
  return out
}

export function exportSql(entries: HistoryEntry[]): string {
  return entries
    .toReversed()
    .map((entry) => {
      const header = `${entry.time} | ${entry.connection} | ${entry.database} | ${entry.source} | ${entry.ms} ms`
      const sql = entry.sql.trimEnd()
      const body = entry.success ? terminate(sql) : comment(sql)
      return comment(header) + '\n' + body + '\n'
    })
    .join('\n')
}
