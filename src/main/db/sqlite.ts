import { constants, DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import { resolve } from 'node:path'
import type { Cell, HistoryEntry, QueryResult, TableInfo } from '../../shared/api'
import { APP_DATA_ERROR } from './app-data'
import { timestamp, type Driver, type Log } from './driver'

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

export class SqliteDriver implements Driver {
  readonly database = 'main'
  private db?: DatabaseSync
  private denied?: string

  constructor(
    private connection: { name: string; path: string },
    private log: Log,
    private isAppData: (path: string) => boolean = () => false
  ) {}

  async connect(): Promise<void> {
    if (this.isAppData(this.connection.path)) throw new Error(APP_DATA_ERROR)
    if (this.db) return
    const db = new DatabaseSync(this.connection.path)
    // Refuse before SQLite opens (and creates) the file. Node 22 lacks setAuthorizer;
    // checkAttached below still catches it afterwards there.
    db.setAuthorizer?.((action, file) => {
      if (action !== constants.SQLITE_ATTACH) return constants.SQLITE_OK
      this.denied = this.attachRefusal(file)
      return this.denied ? constants.SQLITE_DENY : constants.SQLITE_OK
    })
    this.db = db
  }

  private attachRefusal(file: string | null): string | undefined {
    // SQLite passes no name when the file is an expression rather than a string literal.
    if (file === null) return 'ATTACH 的文件名必须是字符串字面量'
    let path = file
    if (/^file:/i.test(path)) {
      path = path.slice(5).split(/[?#]/)[0]
      if (path.startsWith('//')) path = path.slice(path.indexOf('/', 2))
      path = decodeURIComponent(path)
    }
    if (!path || path === ':memory:') return undefined
    return this.isAppData(resolve(path)) ? APP_DATA_ERROR : undefined
  }

  // ATTACH accepts any expression and URI, so check the files SQLite actually opened.
  private checkAttached(db: DatabaseSync): void {
    for (const { name, file } of db.prepare('PRAGMA database_list').all()) {
      if (!this.isAppData(String(file ?? ''))) continue
      if (name !== 'main') db.exec(`DETACH "${String(name).replaceAll('"', '""')}"`)
      throw new Error(APP_DATA_ERROR)
    }
  }

  async close(): Promise<void> {
    this.db?.close()
    this.db = undefined
  }

  async listDatabases(): Promise<string[]> {
    const result = this.execute('PRAGMA database_list', '对象浏览')
    return result.rows.map((row) => String(row[1]))
  }

  async listTables(): Promise<TableInfo[]> {
    const result = this.execute(
      "SELECT name, sql FROM main.sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
      '对象浏览'
    )
    return result.rows.map(([name, ddl]) => ({ name: String(name), ddl: String(ddl) }))
  }

  async openTable(table: string): Promise<QueryResult> {
    return this.execute(`SELECT * FROM main."${table.replaceAll('"', '""')}" LIMIT 1000`, '打开表')
  }

  async query(sql: string): Promise<QueryResult> {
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
          this.checkAttached(this.db)
          // sqlite3_changes retains the preceding DML count for DDL and transaction control.
          if (/^(INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(sql.replace(trivia, ''))) {
            rowCount = Number(changes)
          }
        }
        result = { columns, rows, rowCount, ms: 0 }
      } catch (thrown) {
        let cause = thrown
        if (this.denied) cause = new Error(this.denied)
        if (sql === remaining) sql = failedStatement(sql)
        error = cause instanceof Error ? cause.message : String(cause)
        throw cause
      } finally {
        this.denied = undefined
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
