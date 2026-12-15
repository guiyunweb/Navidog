import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import type { Cell, HistoryEntry, QueryResult, TableInfo } from '../../shared/api'
import type { Driver } from './driver'

type Log = (entry: Omit<HistoryEntry, 'id'>) => void

function cell(value: SQLOutputValue): Cell {
  if (typeof value === 'bigint') {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString()
  }
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString('hex')}'`
  return value
}

// SQLite returns a finalized statement for input containing only separators or comments.
const trivia = /^(?:[\s;]+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?(?:\*\/|$))+/u

// A failed prepare has no sourceSQL. Skip quoted text and comments so that the
// unexecuted tail of a batch does not appear in the failed history entry.
const comments = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g

function failedStatement(input: string): string {
  // Comments may sit anywhere in the header, e.g. CREATE /* x */ TRIGGER.
  const trigger = /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(
    input.replace(comments, ' ').replace(trivia, '')
  )
  const tokens =
    /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|`(?:``|[^`])*(?:`|$)|\[[^\]]*(?:\]|$)|\bCASE\b|\bEND\b|;/gi
  let previous = ''
  let cases = 0
  for (const match of input.matchAll(tokens)) {
    const token = match[0].toUpperCase()
    if (token.startsWith('--') || token.startsWith('/*')) continue
    if (token === 'CASE') cases++
    // In a trigger body only the END that closes BEGIN (not a CASE … END) ends the statement.
    let closesBody = false
    if (token === 'END') {
      if (cases > 0) cases--
      else closesBody = true
    }
    if (token === ';' && (!trigger || previous === 'BODY_END'))
      return input.slice(0, match.index + 1)
    previous = closesBody ? 'BODY_END' : token
  }
  return input
}

function timestamp(): string {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
}

export class SqliteDriver implements Driver {
  private db?: DatabaseSync

  constructor(
    private connection: { name: string; path: string },
    private log: Log
  ) {}

  connect(): void {
    this.db ??= new DatabaseSync(this.connection.path)
  }

  close(): void {
    this.db?.close()
    this.db = undefined
  }

  listDatabases(): string[] {
    const result = this.execute('PRAGMA database_list', '对象浏览')
    return result.rows.map((row) => String(row[1]))
  }

  listTables(): TableInfo[] {
    const result = this.execute(
      "SELECT name, sql FROM main.sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
      '对象浏览'
    )
    return result.rows.map(([name, ddl]) => ({ name: String(name), ddl: String(ddl) }))
  }

  openTable(table: string): QueryResult {
    return this.execute(`SELECT * FROM main."${table.replaceAll('"', '""')}" LIMIT 1000`, '打开表')
  }

  query(sql: string): QueryResult {
    return this.execute(sql, '查询编辑器')
  }

  private execute(input: string, source: HistoryEntry['source']): QueryResult {
    if (!this.db) throw new Error('连接已关闭')
    let remaining = input.trim()
    let result: QueryResult | undefined
    while (remaining.replace(trivia, '')) {
      // Drop empty statements (";;") so a failure is attributed to the real statement.
      remaining = remaining.replace(/^[\s;]+/, '')
      const time = timestamp()
      const start = performance.now()
      let sql = remaining
      let error: string | null = null
      let rowCount = 0
      try {
        if (sql.includes('\0')) throw new Error('SQL 含有空字符')
        // Use SQLite's own statement boundary, including quoted semicolons and trigger bodies.
        const statement = this.db.prepare(remaining)
        sql = statement.sourceSQL
        remaining = remaining.slice(sql.length).trim()
        const columns = statement.columns().map((c) => c.name)
        const rows: Cell[][] = []
        if (columns.length) {
          statement.setReadBigInts(true)
          statement.setReturnArrays(true)
          for (const row of statement.iterate()) {
            if (source === '对象浏览' || rows.length < 1000) rows.push(Object.values(row).map(cell))
            rowCount++
          }
        } else {
          const { changes } = statement.run()
          // sqlite3_changes retains the preceding DML count for DDL and transaction control.
          if (/^(INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(sql.replace(trivia, ''))) {
            rowCount = Number(changes)
          }
        }
        result = { columns, rows, rowCount, ms: 0 }
      } catch (cause) {
        if (sql === remaining) sql = failedStatement(sql)
        error = cause instanceof Error ? cause.message : String(cause)
        throw cause
      } finally {
        const ms = Math.round((performance.now() - start) * 1000) / 1000
        if (result && error === null) result.ms = ms
        this.safeLog({
          time,
          connection: this.connection.name,
          database: 'main',
          source,
          sql,
          ms,
          rowCount,
          success: error === null,
          error
        })
      }
    }
    if (!result) throw new Error('请输入 SQL 语句')
    return result
  }

  // A history write failure must not mask the real outcome of the user's statement.
  private safeLog(entry: Omit<HistoryEntry, 'id'>): void {
    try {
      this.log(entry)
    } catch (cause) {
      console.error('历史日志写入失败', cause)
    }
  }
}
