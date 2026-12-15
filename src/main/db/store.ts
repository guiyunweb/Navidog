import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type { Connection, HistoryEntry, HistoryFilter, MysqlOptions } from '../../shared/api'

export class Store {
  private db: DatabaseSync

  constructor(directory: string) {
    this.db = new DatabaseSync(join(directory, 'navidog.db'))
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS connections (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, path TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mysql_connections (
        id INTEGER PRIMARY KEY REFERENCES connections(id), options TEXT NOT NULL, password BLOB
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
    const rows = this.db
      .prepare(
        `
      SELECT c.id, c.name, c.path, m.options, m.password IS NULL AS locked
      FROM connections c LEFT JOIN mysql_connections m ON c.id = m.id ORDER BY c.id
    `
      )
      .all()
    return rows.map(({ id, name, path, options, locked }) => ({
      id: Number(id),
      name: String(name),
      path: String(path),
      ...(options ? { mysql: JSON.parse(String(options)), needsPassword: Boolean(locked) } : {})
    }))
  }

  ciphertext(id: number): Uint8Array | undefined {
    return this.db.prepare('SELECT password FROM mysql_connections WHERE id = ?').get(id)
      ?.password as Uint8Array | undefined
  }

  // An empty ciphertext (no keyring) clears the stale one: the user must enter it next time.
  savePassword(id: number, ciphertext: Uint8Array): void {
    this.db
      .prepare('UPDATE mysql_connections SET password = ? WHERE id = ?')
      .run(ciphertext.length ? ciphertext : null, id)
  }

  add(name: string, path: string, mysql?: MysqlOptions, ciphertext?: Uint8Array): Connection {
    this.db.exec('BEGIN')
    try {
      const { lastInsertRowid } = this.db
        .prepare('INSERT INTO connections(name, path) VALUES (?, ?)')
        .run(name, path)
      const id = Number(lastInsertRowid)
      if (mysql) {
        this.db
          .prepare('INSERT INTO mysql_connections(id, options, password) VALUES (?, ?, ?)')
          .run(id, JSON.stringify(mysql), ciphertext?.length ? ciphertext : null)
      }
      this.db.exec('COMMIT')
      return { id, name, path, ...(mysql ? { mysql, needsPassword: false } : {}) }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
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

const sqliteTokens =
  /--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|`(?:``|[^`])*(?:`|$)|\[[^\]]*(?:\]|$)|;|[^\s'"`[;/-]+|./g
// MySQL: "#" and "-- " start comments, quotes take backslash escapes, no [identifiers].
const mysqlTokens =
  /#[^\r\n]*|--(?=\s|$)[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:\\[\s\S]|''|[^'\\])*(?:'|$)|"(?:\\[\s\S]|""|[^"\\])*(?:"|$)|`(?:``|[^`])*(?:`|$)|;|[^\s'"`;/#-]+|./g

// Make a successful statement safe to concatenate with the next one: close a block
// comment the server tolerated at end of input, and terminate on its own line when the
// last real token is not ";" (a ";" inside a trailing line comment does not count).
function terminate(sql: string, mysql: boolean): string {
  let last = ''
  let openBlock = false
  for (const [token] of sql.matchAll(mysql ? mysqlTokens : sqliteTokens)) {
    if (token.startsWith('--') || (mysql && token.startsWith('#'))) continue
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

export function exportSql(entries: HistoryEntry[], mysql = new Set<string>()): string {
  return entries
    .toReversed()
    .map((entry) => {
      const header = `${entry.time} | ${entry.connection} | ${entry.database} | ${entry.source} | ${entry.ms} ms`
      const sql = entry.sql.trimEnd()
      const body = entry.success ? terminate(sql, mysql.has(entry.connection)) : comment(sql)
      return comment(header) + '\n' + body + '\n'
    })
    .join('\n')
}
