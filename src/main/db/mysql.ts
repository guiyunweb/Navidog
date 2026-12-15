import type { Connection as CoreConnection, FieldPacket, ResultSetHeader } from 'mysql2'
import {
  createConnection,
  createPool,
  type Connection,
  type ConnectionOptions,
  type Pool
} from 'mysql2/promise'
import { connect as tcp, isIP } from 'node:net'
import type { Cell, HistoryEntry, MysqlOptions, QueryResult, TableInfo } from '../../shared/api'
import { timestamp, type Driver, type Log } from './driver'
import { statements } from './mysql-statements'

const IN_TRANSACTION = 0x0001
const NO_BACKSLASH_ESCAPES = 0x0200
const DISPLAYED = 1000
export const LOST_TRANSACTION = '连接已断开，未提交的事务已丢失'
const STOPPED = '查询已停止 (Query execution was interrupted)'

function identifier(name: string): string {
  return '`' + name.replaceAll('`', '``') + '`'
}

function cell(value: unknown): Cell {
  if (Buffer.isBuffer(value)) return `X'${value.toString('hex')}'`
  if (value === null || typeof value === 'number' || typeof value === 'string') return value
  return JSON.stringify(value)
}

// mysql2's promise wrappers hold the callback connection, which has the streaming API.
// serverStatus is the status word of the last OK/EOF packet (untyped in mysql2).
type Core = CoreConnection & { serverStatus: number }
function core(connection: Connection): Core {
  return (connection as unknown as { connection: Core }).connection
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

// Keep the SQL inside /*!NNNNN … */: the server executes it.
function changesSchema(sql: string): boolean {
  const plain = sql.replace(
    /#[^\r\n]*|--(?=\s)[^\r\n]*|\/\*!\d*([\s\S]*?)\*\/|\/\*[\s\S]*?\*\//g,
    (_, executable?: string) => ` ${executable ?? ''} `
  )
  return /^\s*(USE\b|DROP\s+(DATABASE|SCHEMA)\b)/i.test(plain)
}

interface Outcome {
  columns: string[]
  rows: Cell[][]
  rowCount: number
  resultSet: boolean
  header?: ResultSetHeader
}

// Stream rows so that only the displayed rows stay in memory. A CALL returns its
// result sets followed by an OK packet: keep the last result set.
function stream(core: Core, sql: string, keep: number): Promise<Outcome> {
  return new Promise<Outcome>((resolve, reject) => {
    const outcome: Outcome = { columns: [], rows: [], rowCount: 0, resultSet: false }
    // A query without a callback does not hear that the connection was lost: mysql2
    // reports it on the connection instead.
    const lost = (cause: Error): void => reject(cause)
    core.once('error', lost)
    const done = (): void => void core.off('error', lost)
    core
      .query({ sql, rowsAsArray: true })
      .on('fields', (fields?: FieldPacket[]) => {
        if (!fields) return
        Object.assign(outcome, { columns: fields.map((f) => f.name), rows: [], rowCount: 0 })
        outcome.resultSet = true
      })
      .on('result', (row: unknown[] | ResultSetHeader) => {
        if (!Array.isArray(row)) outcome.header = row
        else {
          if (outcome.rows.length < keep) outcome.rows.push(row.map(cell))
          outcome.rowCount++
        }
      })
      .on('error', (cause: Error) => {
        done()
        reject(cause)
      })
      .on('end', () => {
        done()
        resolve(outcome)
      })
  })
}

export class MysqlDriver implements Driver {
  private session?: Connection
  private pool!: Pool
  private browsing = Promise.resolve()
  private running = false
  private stopping?: Promise<void>
  private killed = false
  private noBackslash = false
  private inTransaction = false
  private dead = false
  private lost = false
  private checkDatabase = false
  // Reconnecting a dropped session failed: the service discards this driver.
  broken = false
  database: string

  constructor(
    private name: string,
    private options: MysqlOptions,
    private password: () => Promise<string>,
    private log: Log
  ) {
    this.database = options.database
  }

  private config(password: string): ConnectionOptions {
    const { host, port, user, ssl, verifyCertificate } = this.options
    return {
      host,
      port,
      user,
      password,
      allowPublicKeyRetrieval: host === '127.0.0.1' || host === '::1',
      ssl: ssl
        ? { rejectUnauthorized: verifyCertificate, verifyIdentity: verifyCertificate }
        : undefined,
      // mysql2 sends no SNI for an IP host, so Node would check the certificate against
      // "localhost". Name the socket's host so the check uses the IP the user entered.
      ...(ssl && verifyCertificate && isIP(host)
        ? { stream: () => Object.assign(tcp(port, host), { _host: host }) }
        : {}),
      rowsAsArray: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: false,
      jsonStrings: true,
      dateStrings: true,
      multipleStatements: false,
      flags: ['-LOCAL_FILES']
    }
  }

  private async open(password: string): Promise<void> {
    const session = await createConnection({
      ...this.config(password),
      database: this.database || undefined
    })
    session.on('error', () => {
      if (this.session !== session) return
      this.dead = true
      this.lost ||= this.inTransaction
      this.inTransaction = false
    })
    this.session = session
    this.dead = false
    this.inTransaction = false
    // The handshake reports the initial sql_mode before the first batch is split.
    this.noBackslash = Boolean(core(session).serverStatus & NO_BACKSLASH_ESCAPES)
  }

  async connect(): Promise<void> {
    const password = await this.password()
    await this.open(password)
    this.pool = createPool({ ...this.config(password), connectionLimit: 2 })
  }

  async close(): Promise<void> {
    this.session?.destroy()
    await this.pool?.end()
  }

  // Reserve one of the two pool slots for Stop, even if a preview is waiting on a lock.
  private browse(
    sql: string,
    database: string,
    source: '对象浏览' | '打开表' = '对象浏览'
  ): Promise<QueryResult> {
    const task = this.browsing.then(() => this.execute(sql, source, database, true))
    this.browsing = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  async listDatabases(): Promise<string[]> {
    const result = await this.browse('SHOW DATABASES', '')
    return result.rows.map(([name]) => String(name))
  }

  async listTables(database = this.database): Promise<TableInfo[]> {
    if (!database) return []
    const result = await this.browse('SHOW TABLES FROM ' + identifier(database), database)
    return result.rows.map(([name]) => ({ name: String(name), ddl: '' }))
  }

  async openTable(table: string, database = this.database): Promise<QueryResult> {
    if (!database) throw new Error('请先选择数据库')
    // Fetch one row past the display limit: enough to say "more", without reading the table.
    const result = await this.browse(
      `SELECT * FROM ${identifier(database)}.${identifier(table)} LIMIT ${DISPLAYED + 1}`,
      database,
      '打开表'
    )
    return result.rowCount > DISPLAYED ? { ...result, capped: true } : result
  }

  async cancel(): Promise<void> {
    if (!this.running || !this.session) return
    // Still reconnecting: there is no statement to kill yet; do not send the first one.
    if (this.dead) {
      this.killed = true
      return
    }
    // A failed KILL must neither stick (Stop can be retried) nor discard the result.
    this.stopping ??= this.pool.query('KILL QUERY ' + this.session.threadId).then(
      () => {
        this.killed = true
      },
      (cause) => {
        this.stopping = undefined
        throw cause
      }
    )
    await this.stopping
  }

  private fail(sql: string, error: string): never {
    this.log({
      time: timestamp(),
      connection: this.name,
      database: this.database,
      sql: sql.trim(),
      source: '查询编辑器',
      ms: 0,
      rowCount: 0,
      success: false,
      error
    })
    throw new Error(error)
  }

  // Ask whether Stop took effect; wait for an in-flight KILL first.
  private async wasStopped(): Promise<boolean> {
    await this.stopping?.catch(() => {})
    return this.killed
  }

  private async reconnect(input: string): Promise<void> {
    const start = performance.now()
    const time = timestamp()
    try {
      await this.open(await this.password())
    } catch (cause) {
      this.broken = true
      this.log({
        time,
        connection: this.name,
        database: this.database,
        sql: input.trim(),
        source: '查询编辑器',
        ms: Math.round(performance.now() - start),
        rowCount: 0,
        success: false,
        error: '重新连接失败：' + message(cause)
      })
      throw cause
    }
  }

  async query(input: string): Promise<QueryResult> {
    if (this.running) this.fail(input, '当前连接有查询正在执行')
    this.running = true
    try {
      if (this.dead) {
        if (this.lost) {
          this.lost = false
          this.fail(input, LOST_TRANSACTION)
        }
        await this.reconnect(input)
        if (this.killed) this.fail(input, '已停止，语句未执行')
      }
      let result: QueryResult | undefined
      const batch = statements(input, () => this.noBackslash)
      for (const sql of batch) {
        result = await this.execute(sql, '查询编辑器', this.database)
        if (this.checkDatabase) {
          // Servers can disable session_track_schema. Ask only after schema changes,
          // never between arbitrary statements (ROW_COUNT and FOUND_ROWS are session state).
          const current = await this.execute('SELECT DATABASE()', '对象浏览', '')
          this.database = String(current.rows[0][0] ?? '')
          this.checkDatabase = false
        }
        if (this.stopping && (await this.wasStopped())) {
          const remaining = [...batch].length
          if (remaining) throw new Error(`已停止，后续 ${remaining} 条未执行`)
        }
      }
      if (!result) throw new Error('请输入 SQL 语句')
      return result
    } finally {
      // Do not let a late KILL hit the next batch or hide an execution error.
      await this.stopping?.catch(() => {})
      this.stopping = undefined
      this.killed = false
      this.running = false
    }
  }

  private async execute(
    sql: string,
    source: HistoryEntry['source'],
    database: string,
    pooled = false
  ): Promise<QueryResult> {
    const time = timestamp()
    const start = performance.now()
    const result: QueryResult = { columns: [], rows: [], rowCount: 0, ms: 0 }
    let error: string | null = null
    try {
      const keep = source === '对象浏览' ? Infinity : DISPLAYED
      let outcome: Outcome
      if (pooled) {
        const connection = await this.pool.getConnection()
        try {
          outcome = await stream(core(connection), sql, keep)
        } finally {
          connection.release()
        }
      } else {
        const client = core(this.session!)
        try {
          outcome = await stream(client, sql, keep)
        } catch (cause) {
          if (!(cause as { fatal?: boolean }).fatal) throw cause
          this.dead = true
          const lost = this.inTransaction || this.lost
          this.inTransaction = this.lost = false
          throw lost ? new Error(LOST_TRANSACTION) : cause
        } finally {
          this.inTransaction = !this.dead && Boolean(client.serverStatus & IN_TRANSACTION)
          this.noBackslash = Boolean(client.serverStatus & NO_BACKSLASH_ESCAPES)
        }
      }
      const { columns, rows, rowCount, resultSet, header } = outcome
      if (resultSet) {
        // An interrupted standalone SLEEP returns a row instead of raising ER_QUERY_INTERRUPTED.
        // Discard result sets after Stop, but preserve OK packets for completed writes.
        if (source === '查询编辑器' && this.stopping && (await this.wasStopped()))
          throw new Error(STOPPED)
        if (source === '对象浏览' && !pooled) database = String(rows[0]?.[0] ?? '')
        Object.assign(result, { columns, rows, rowCount })
      } else if (header) {
        result.rowCount = header.affectedRows
        // Use the server's session tracking packet, including for quoted USE names.
        const schema = header.stateChanges?.schema
        if (schema != null) this.database = schema
        else this.checkDatabase = changesSchema(sql)
      }
      return result
    } catch (cause) {
      error = message(cause)
      throw cause
    } finally {
      result.ms = Math.round((performance.now() - start) * 1000) / 1000
      this.log({
        time,
        connection: this.name,
        database,
        sql,
        source,
        ms: result.ms,
        rowCount: result.rowCount,
        success: error === null,
        error
      })
    }
  }
}
