import { readFile } from 'node:fs/promises'
import type { Connection as CoreConnection, FieldPacket, ResultSetHeader } from 'mysql2'
import {
  createConnection,
  createPool,
  type Connection,
  type ConnectionOptions,
  type Pool
} from 'mysql2/promise'
import { connect as tcp, isIP } from 'node:net'
import type {
  Cell,
  ColumnInfo,
  ConnectionRuntimeInfo,
  DatabaseInfo,
  ErModel,
  ErRelation,
  ErTable,
  ForeignKeyInfo,
  HistoryEntry,
  HistorySource,
  IndexInfo,
  MysqlOptions,
  ObjectItem,
  ObjectKind,
  QueryResult,
  SchemaSummary,
  StatementResult,
  TableChanges,
  TableDataQuery,
  TableDataResult,
  TableDetail,
  TableFilter,
  TableInfo,
  TableSort,
  TestConnectionResult
} from '../../shared/api'
import { openSshTunnel, type SshTunnel } from './ssh'
import { statements } from './mysql-statements'
import { timestamp } from './store'

export type Log = (entry: Omit<HistoryEntry, 'id'>) => void

const IN_TRANSACTION = 0x0001
const NO_BACKSLASH_ESCAPES = 0x0200
const DISPLAYED = 1000
export const LOST_TRANSACTION = '连接已断开，未提交的事务已丢失'
const STOPPED = '查询已停止 (Query execution was interrupted)'

export function identifier(name: string): string {
  return '`' + name.replaceAll('`', '``') + '`'
}

export function sqlLiteral(value: Cell): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL'
  const str = String(value)
  if (/^X'[0-9a-fA-F]*'$/.test(str)) return str
  return (
    "'" +
    str
      .replaceAll('\\', '\\\\')
      .replaceAll("'", "\\'")
      .replaceAll('\0', '\\0')
      .replaceAll('\n', '\\n')
      .replaceAll('\r', '\\r') +
    "'"
  )
}

function cell(value: unknown): Cell {
  if (Buffer.isBuffer(value)) return `X'${value.toString('hex')}'`
  if (value === null || typeof value === 'number' || typeof value === 'string') return value
  return JSON.stringify(value)
}

type Core = CoreConnection & { serverStatus: number }
function core(connection: Connection): Core {
  return (connection as unknown as { connection: Core }).connection
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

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

function stream(coreClient: Core, sql: string, keep: number): Promise<Outcome> {
  return new Promise<Outcome>((resolve, reject) => {
    const outcome: Outcome = { columns: [], rows: [], rowCount: 0, resultSet: false }
    const lost = (cause: Error): void => reject(cause)
    coreClient.once('error', lost)
    const done = (): void => void coreClient.off('error', lost)
    coreClient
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

async function buildConfig(
  options: MysqlOptions,
  password: string,
  overrideHost?: string,
  overridePort?: number
): Promise<ConnectionOptions> {
  const host = overrideHost ?? options.host
  const port = overridePort ?? options.port
  const { user, ssl, verifyCertificate, caPath, connectTimeout } = options
  let ca: Buffer | undefined
  if (ssl && caPath?.trim()) {
    ca = await readFile(caPath.trim())
  }
  const verifyHost = options.host
  return {
    host,
    port,
    user,
    password,
    connectTimeout: connectTimeout && connectTimeout > 0 ? connectTimeout * 1000 : 10000,
    allowPublicKeyRetrieval: host === '127.0.0.1' || host === '::1',
    ssl: ssl
      ? {
          rejectUnauthorized: verifyCertificate,
          verifyIdentity: verifyCertificate,
          ...(ca ? { ca } : {})
        }
      : undefined,
    // mysql2 sends no SNI for an IP host, so Node would check the certificate against
    // "localhost". Name the socket's host so the check uses the IP the user entered.
    ...(ssl && verifyCertificate && isIP(verifyHost)
      ? { stream: () => Object.assign(tcp(port, host), { _host: verifyHost }) }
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

export async function testMysqlConnection(
  options: MysqlOptions,
  password: string,
  sshSecret = ''
): Promise<TestConnectionResult> {
  const start = performance.now()
  let tunnel: SshTunnel | undefined
  let conn: Connection | undefined
  try {
    if (options.ssh?.enabled) {
      tunnel = await openSshTunnel(
        options.ssh,
        sshSecret,
        options.host,
        options.port,
        (options.connectTimeout ?? 15) * 1000
      )
    }
    const cfg = await buildConfig(options, password, tunnel?.host, tunnel?.port)
    conn = await createConnection({ ...cfg, database: options.database || undefined })
    const [rows] = await conn.query({ sql: 'SELECT VERSION()', rowsAsArray: true })
    const version = String((rows as unknown[][])[0]?.[0] ?? 'MySQL')
    return { version, ms: Math.round(performance.now() - start) }
  } finally {
    conn?.destroy()
    await tunnel?.close().catch(() => {})
  }
}

function buildWhereClause(filters?: TableFilter[]): string {
  if (!filters?.length) return ''
  const parts: string[] = []
  for (const f of filters) {
    if (!f.column) continue
    const col = identifier(f.column)
    if (f.op === 'IS NULL' || f.op === 'IS NOT NULL') {
      parts.push(`${col} ${f.op}`)
    } else {
      parts.push(`${col} ${f.op} ${sqlLiteral(f.value)}`)
    }
  }
  return parts.length ? ' WHERE ' + parts.join(' AND ') : ''
}

function buildOrderClause(sort?: TableSort): string {
  if (!sort?.column) return ''
  const dir = sort.dir === 'DESC' ? 'DESC' : 'ASC'
  return ` ORDER BY ${identifier(sort.column)} ${dir}`
}

export class MysqlDriver {
  private session?: Connection
  private pool!: Pool
  private tunnel?: SshTunnel
  private browsing = Promise.resolve()
  private running = false
  private stopping?: Promise<void>
  private killed = false
  private noBackslash = false
  private inTransaction = false
  private dead = false
  private lost = false
  private checkDatabase = false
  broken = false
  database: string

  constructor(
    private name: string,
    private options: MysqlOptions,
    private password: () => Promise<string>,
    private sshSecret: () => Promise<string>,
    private log: Log
  ) {
    this.database = options.database
  }

  get isInTransaction(): boolean {
    return this.inTransaction
  }

  private async ensureTunnel(): Promise<void> {
    if (!this.options.ssh?.enabled) return
    if (this.tunnel) return
    const secret = await this.sshSecret()
    this.tunnel = await openSshTunnel(
      this.options.ssh,
      secret,
      this.options.host,
      this.options.port,
      (this.options.connectTimeout ?? 15) * 1000
    )
  }

  private async open(password: string): Promise<void> {
    await this.ensureTunnel()
    const cfg = await buildConfig(this.options, password, this.tunnel?.host, this.tunnel?.port)
    const session = await createConnection({
      ...cfg,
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
    this.noBackslash = Boolean(core(session).serverStatus & NO_BACKSLASH_ESCAPES)
  }

  async connect(): Promise<void> {
    const password = await this.password()
    await this.open(password)
    const cfg = await buildConfig(this.options, password, this.tunnel?.host, this.tunnel?.port)
    this.pool = createPool({ ...cfg, connectionLimit: 3 })
  }

  async close(): Promise<void> {
    this.session?.destroy()
    this.session = undefined
    await this.pool?.end().catch(() => {})
    await this.tunnel?.close().catch(() => {})
    this.tunnel = undefined
  }

  private browse(
    sql: string,
    database: string,
    source: HistorySource = '对象浏览',
    keep = Infinity
  ): Promise<QueryResult> {
    const task = this.browsing.then(() => this.execute(sql, source, database, true, keep))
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

  async serverInfo(): Promise<ConnectionRuntimeInfo> {
    const [verRes, sessRes] = await Promise.all([
      this.browse('SELECT VERSION()', '', '对象浏览', 1),
      this.browse("SHOW STATUS LIKE 'Threads_connected'", '', '对象浏览', 1)
    ])
    return {
      connected: true,
      version: String(verRes.rows[0]?.[0] ?? ''),
      sessions: Number(sessRes.rows[0]?.[1] ?? 1)
    }
  }

  async databaseInfo(database: string): Promise<DatabaseInfo> {
    const res = await this.browse(
      `SELECT SCHEMA_NAME, IFNULL(DEFAULT_CHARACTER_SET_NAME, ''), IFNULL(DEFAULT_COLLATION_NAME, '')
       FROM information_schema.SCHEMATA
       WHERE SCHEMA_NAME = ${sqlLiteral(database)}`,
      database,
      '对象浏览',
      1
    )
    return {
      name: String(res.rows[0]?.[0] ?? database),
      charset: String(res.rows[0]?.[1] ?? ''),
      collation: String(res.rows[0]?.[2] ?? '')
    }
  }

  async listTables(database = this.database): Promise<TableInfo[]> {
    if (!database) return []
    const result = await this.browse(
      `SELECT TABLE_NAME, IFNULL(ENGINE, ''), IFNULL(TABLE_ROWS, 0), IFNULL(DATA_LENGTH, 0),
              IFNULL(DATE_FORMAT(CREATE_TIME, '%Y-%m-%d %H:%i:%s'), ''),
              IFNULL(DATE_FORMAT(UPDATE_TIME, '%Y-%m-%d %H:%i:%s'), ''),
              IFNULL(TABLE_COLLATION, ''), IFNULL(TABLE_COMMENT, '')
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ${sqlLiteral(database)} AND TABLE_TYPE = 'BASE TABLE'
       ORDER BY TABLE_NAME`,
      database
    )
    return result.rows.map((r) => ({
      name: String(r[0] ?? ''),
      engine: String(r[1] ?? ''),
      rows: Number(r[2] ?? 0),
      dataLength: Number(r[3] ?? 0),
      createTime: String(r[4] ?? ''),
      updateTime: String(r[5] ?? ''),
      collation: String(r[6] ?? ''),
      comment: String(r[7] ?? ''),
      ddl: ''
    }))
  }

  async listObjects(kind: ObjectKind, database = this.database): Promise<ObjectItem[]> {
    if (kind === 'user') {
      const res = await this.browse(
        "SELECT CONCAT(User, '@', Host) AS name, plugin, IF(account_locked='Y','已锁定','正常') FROM mysql.user ORDER BY User, Host",
        'mysql'
      )
      return res.rows.map((r) => ({
        name: String(r[0] ?? ''),
        kind: 'user',
        extra: String(r[1] ?? ''),
        comment: String(r[2] ?? ''),
        created: '',
        ddl: ''
      }))
    }
    if (!database) return []
    if (kind === 'table') {
      const tables = await this.listTables(database)
      return tables.map((t) => ({
        name: t.name,
        kind: 'table',
        extra: t.engine,
        comment: t.comment,
        created: t.createTime,
        ddl: t.ddl
      }))
    }
    if (kind === 'view') {
      const res = await this.browse(
        `SELECT TABLE_NAME, DEFINER, SECURITY_TYPE
         FROM information_schema.VIEWS
         WHERE TABLE_SCHEMA = ${sqlLiteral(database)}
         ORDER BY TABLE_NAME`,
        database
      )
      return res.rows.map((r) => ({
        name: String(r[0] ?? ''),
        kind: 'view',
        extra: String(r[2] ?? ''),
        comment: String(r[1] ?? ''),
        created: '',
        ddl: ''
      }))
    }
    if (kind === 'function' || kind === 'procedure') {
      const type = kind === 'function' ? 'FUNCTION' : 'PROCEDURE'
      const res = await this.browse(
        `SELECT ROUTINE_NAME, IFNULL(DTD_IDENTIFIER, ''), IFNULL(ROUTINE_COMMENT, ''),
                IFNULL(DATE_FORMAT(CREATED, '%Y-%m-%d %H:%i:%s'), '')
         FROM information_schema.ROUTINES
         WHERE ROUTINE_SCHEMA = ${sqlLiteral(database)} AND ROUTINE_TYPE = '${type}'
         ORDER BY ROUTINE_NAME`,
        database
      )
      return res.rows.map((r) => ({
        name: String(r[0] ?? ''),
        kind,
        extra: String(r[1] ?? ''),
        comment: String(r[2] ?? ''),
        created: String(r[3] ?? ''),
        ddl: ''
      }))
    }
    if (kind === 'trigger') {
      const res = await this.browse(
        `SELECT TRIGGER_NAME, CONCAT(ACTION_TIMING, ' ', EVENT_MANIPULATION, ' ON ', EVENT_OBJECT_TABLE),
                '', IFNULL(DATE_FORMAT(CREATED, '%Y-%m-%d %H:%i:%s'), '')
         FROM information_schema.TRIGGERS
         WHERE TRIGGER_SCHEMA = ${sqlLiteral(database)}
         ORDER BY TRIGGER_NAME`,
        database
      )
      return res.rows.map((r) => ({
        name: String(r[0] ?? ''),
        kind: 'trigger',
        extra: String(r[1] ?? ''),
        comment: '',
        created: String(r[3] ?? ''),
        ddl: ''
      }))
    }
    // event
    const res = await this.browse(
      `SELECT EVENT_NAME, CONCAT(EVENT_TYPE, ' · ', STATUS), IFNULL(EVENT_COMMENT, ''),
              IFNULL(DATE_FORMAT(CREATED, '%Y-%m-%d %H:%i:%s'), '')
       FROM information_schema.EVENTS
       WHERE EVENT_SCHEMA = ${sqlLiteral(database)}
       ORDER BY EVENT_NAME`,
      database
    )
    return res.rows.map((r) => ({
      name: String(r[0] ?? ''),
      kind: 'event',
      extra: String(r[1] ?? ''),
      comment: String(r[2] ?? ''),
      created: String(r[3] ?? ''),
      ddl: ''
    }))
  }

  async objectDdl(kind: ObjectKind, name: string, database = this.database): Promise<string> {
    if (kind === 'user') {
      const at = name.lastIndexOf('@')
      const user = at >= 0 ? name.slice(0, at) : name
      const host = at >= 0 ? name.slice(at + 1) : '%'
      const res = await this.browse(
        `SHOW GRANTS FOR ${sqlLiteral(user)}@${sqlLiteral(host)}`,
        'mysql'
      )
      return res.rows.map((r) => String(r[0] ?? '') + ';').join('\n')
    }
    if (!database) return ''
    const qualified = `${identifier(database)}.${identifier(name)}`
    const stmtMap: Record<Exclude<ObjectKind, 'user'>, { sql: string; col: number }> = {
      table: { sql: `SHOW CREATE TABLE ${qualified}`, col: 1 },
      view: { sql: `SHOW CREATE VIEW ${qualified}`, col: 1 },
      function: { sql: `SHOW CREATE FUNCTION ${qualified}`, col: 2 },
      procedure: { sql: `SHOW CREATE PROCEDURE ${qualified}`, col: 2 },
      trigger: { sql: `SHOW CREATE TRIGGER ${qualified}`, col: 2 },
      event: { sql: `SHOW CREATE EVENT ${qualified}`, col: 3 }
    }
    const spec = stmtMap[kind]
    const res = await this.browse(spec.sql, database)
    return String(res.rows[0]?.[spec.col] ?? '')
  }

  async tableColumns(database: string, table: string): Promise<ColumnInfo[]> {
    const res = await this.browse(
      `SHOW FULL COLUMNS FROM ${identifier(database)}.${identifier(table)}`,
      database
    )
    return res.rows.map((r) => ({
      name: String(r[0] ?? ''),
      type: String(r[1] ?? ''),
      nullable: String(r[3] ?? '') === 'YES',
      key: (String(r[4] ?? '') as ColumnInfo['key']) || '',
      defaultValue: r[5] === null ? null : String(r[5]),
      extra: String(r[6] ?? ''),
      comment: String(r[8] ?? '')
    }))
  }

  async tableDetail(database: string, table: string): Promise<TableDetail> {
    const tables = await this.listTables(database)
    const info =
      tables.find((t) => t.name === table) ??
      ({
        name: table,
        engine: '',
        rows: 0,
        dataLength: 0,
        createTime: '',
        updateTime: '',
        collation: '',
        comment: '',
        ddl: ''
      } satisfies TableInfo)
    const [columns, ddl, idxRes, fkRes, refRes, trigRes] = await Promise.all([
      this.tableColumns(database, table),
      this.objectDdl('table', table, database).catch(() => ''),
      this.browse(`SHOW INDEX FROM ${identifier(database)}.${identifier(table)}`, database),
      this.browse(
        `SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME,
                IFNULL(r.UPDATE_RULE, ''), IFNULL(r.DELETE_RULE, '')
         FROM information_schema.KEY_COLUMN_USAGE k
         LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
           ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
         WHERE k.TABLE_SCHEMA = ${sqlLiteral(database)} AND k.TABLE_NAME = ${sqlLiteral(table)}
           AND k.REFERENCED_TABLE_NAME IS NOT NULL
         ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
        database
      ),
      this.browse(
        `SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.TABLE_NAME, k.REFERENCED_COLUMN_NAME,
                IFNULL(r.UPDATE_RULE, ''), IFNULL(r.DELETE_RULE, '')
         FROM information_schema.KEY_COLUMN_USAGE k
         LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
           ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
         WHERE k.REFERENCED_TABLE_SCHEMA = ${sqlLiteral(database)} AND k.REFERENCED_TABLE_NAME = ${sqlLiteral(table)}
         ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME`,
        database
      ),
      this.browse(
        `SELECT TRIGGER_NAME, CONCAT(ACTION_TIMING, ' ', EVENT_MANIPULATION), '', IFNULL(DATE_FORMAT(CREATED, '%Y-%m-%d %H:%i:%s'), '')
         FROM information_schema.TRIGGERS
         WHERE EVENT_OBJECT_SCHEMA = ${sqlLiteral(database)} AND EVENT_OBJECT_TABLE = ${sqlLiteral(table)}
         ORDER BY TRIGGER_NAME`,
        database
      )
    ])

    const indexMap = new Map<string, IndexInfo>()
    for (const r of idxRes.rows) {
      const name = String(r[2] ?? '')
      const col = String(r[4] ?? '')
      const nonUnique = Number(r[1] ?? 1)
      const type = String(r[10] ?? 'BTREE')
      const existing = indexMap.get(name)
      if (existing) existing.columns.push(col)
      else indexMap.set(name, { name, columns: [col], unique: nonUnique === 0, type })
    }

    const toFk = (r: Cell[]): ForeignKeyInfo => ({
      name: String(r[0] ?? ''),
      column: String(r[1] ?? ''),
      refTable: String(r[2] ?? ''),
      refColumn: String(r[3] ?? ''),
      onUpdate: String(r[4] ?? ''),
      onDelete: String(r[5] ?? '')
    })

    const triggers: ObjectItem[] = trigRes.rows.map((r) => ({
      name: String(r[0] ?? ''),
      kind: 'trigger',
      extra: String(r[1] ?? ''),
      comment: '',
      created: String(r[3] ?? ''),
      ddl: ''
    }))

    return {
      info: { ...info, ddl },
      columns,
      indexes: [...indexMap.values()],
      foreignKeys: fkRes.rows.map(toFk),
      referencedBy: refRes.rows.map(toFk),
      triggers,
      ddl
    }
  }

  async schemaSummary(database = this.database): Promise<SchemaSummary> {
    if (!database) return {}
    const res = await this.browse(
      `SELECT TABLE_NAME, COLUMN_NAME
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ${sqlLiteral(database)}
       ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      database
    )
    const summary: SchemaSummary = {}
    for (const r of res.rows) {
      const table = String(r[0] ?? '')
      const col = String(r[1] ?? '')
      if (!summary[table]) summary[table] = []
      summary[table].push(col)
    }
    return summary
  }

  async erModel(database: string): Promise<ErModel> {
    const [tablesInfo, colsRes, relRes] = await Promise.all([
      this.listTables(database),
      this.browse(
        `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, EXTRA, COLUMN_COMMENT
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ${sqlLiteral(database)}
         ORDER BY TABLE_NAME, ORDINAL_POSITION`,
        database
      ),
      this.browse(
        `SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = ${sqlLiteral(database)} AND REFERENCED_TABLE_SCHEMA = ${sqlLiteral(database)}
           AND REFERENCED_TABLE_NAME IS NOT NULL
         ORDER BY TABLE_NAME, CONSTRAINT_NAME`,
        database
      )
    ])
    const colMap = new Map<string, ColumnInfo[]>()
    for (const r of colsRes.rows) {
      const t = String(r[0] ?? '')
      const list = colMap.get(t) ?? []
      list.push({
        name: String(r[1] ?? ''),
        type: String(r[2] ?? ''),
        nullable: String(r[3] ?? '') === 'YES',
        key: (String(r[4] ?? '') as ColumnInfo['key']) || '',
        defaultValue: r[5] === null ? null : String(r[5]),
        extra: String(r[6] ?? ''),
        comment: String(r[7] ?? '')
      })
      colMap.set(t, list)
    }
    const tables: ErTable[] = tablesInfo.map((t) => ({
      name: t.name,
      comment: t.comment,
      columns: colMap.get(t.name) ?? []
    }))
    const relations: ErRelation[] = relRes.rows.map((r) => ({
      name: String(r[0] ?? ''),
      fromTable: String(r[1] ?? ''),
      fromColumn: String(r[2] ?? ''),
      toTable: String(r[3] ?? ''),
      toColumn: String(r[4] ?? '')
    }))
    return { database, tables, relations }
  }

  async openTable(table: string, database = this.database): Promise<QueryResult> {
    if (!database) throw new Error('请先选择数据库')
    const result = await this.browse(
      `SELECT * FROM ${identifier(database)}.${identifier(table)} LIMIT ${DISPLAYED + 1}`,
      database,
      '打开表',
      DISPLAYED
    )
    return result.rowCount > DISPLAYED ? { ...result, capped: true } : result
  }

  async tableData(q: TableDataQuery): Promise<TableDataResult> {
    const page = Math.max(1, Math.floor(q.page || 1))
    const pageSize = Math.min(5000, Math.max(1, Math.floor(q.pageSize || 1000)))
    const offset = (page - 1) * pageSize
    const where = buildWhereClause(q.filters)
    const order = buildOrderClause(q.sort)
    const fqTable = `${identifier(q.database)}.${identifier(q.table)}`
    const selectSql = `SELECT * FROM ${fqTable}${where}${order} LIMIT ${offset}, ${pageSize}`
    const countSql = `SELECT COUNT(*) FROM ${fqTable}${where}`

    const [columns, countRes, dataRes] = await Promise.all([
      this.tableColumns(q.database, q.table),
      this.browse(countSql, q.database, '对象浏览', 1),
      this.inTransaction
        ? this.querySingleOnSession(selectSql, '打开表', pageSize)
        : this.browse(selectSql, q.database, '打开表', pageSize)
    ])

    return {
      columns,
      rows: dataRes.rows,
      total: Number(countRes.rows[0]?.[0] ?? dataRes.rowCount),
      page,
      pageSize,
      ms: dataRes.ms,
      sql: selectSql,
      inTransaction: this.inTransaction
    }
  }

  private async querySingleOnSession(
    sql: string,
    source: HistorySource,
    keep = DISPLAYED
  ): Promise<QueryResult> {
    if (this.running) throw new Error('当前连接有查询正在执行')
    this.running = true
    try {
      await this.ensureConnected(sql)
      return await this.execute(sql, source, this.database, false, keep)
    } finally {
      this.running = false
    }
  }

  async applyTableChanges(
    database: string,
    table: string,
    changes: TableChanges
  ): Promise<{ affected: number; ms: number }> {
    const columns = await this.tableColumns(database, table)
    const pkCols = columns.filter((c) => c.key === 'PRI').map((c) => c.name)
    const fqTable = `${identifier(database)}.${identifier(table)}`
    const stmts: string[] = []

    const whereFromKeys = (keys: Record<string, Cell>): string => {
      const targetCols = pkCols.length ? pkCols : Object.keys(keys)
      const clauses = targetCols.map((col) => {
        const val = keys[col]
        return val === null || val === undefined
          ? `${identifier(col)} IS NULL`
          : `${identifier(col)} = ${sqlLiteral(val)}`
      })
      if (!clauses.length) throw new Error('缺少定位条件，无法更新或删除行')
      return clauses.join(' AND ')
    }

    for (const row of changes.inserts) {
      const entries = Object.entries(row).filter(([, v]) => v !== undefined)
      if (!entries.length) {
        stmts.push(`INSERT INTO ${fqTable} () VALUES ()`)
      } else {
        const cols = entries.map(([k]) => identifier(k)).join(', ')
        const vals = entries.map(([, v]) => sqlLiteral(v)).join(', ')
        stmts.push(`INSERT INTO ${fqTable} (${cols}) VALUES (${vals})`)
      }
    }

    for (const upd of changes.updates) {
      const sets = Object.entries(upd.changes).map(
        ([k, v]) => `${identifier(k)} = ${sqlLiteral(v)}`
      )
      if (!sets.length) continue
      const limit = pkCols.length ? '' : ' LIMIT 1'
      stmts.push(
        `UPDATE ${fqTable} SET ${sets.join(', ')} WHERE ${whereFromKeys(upd.keys)}${limit}`
      )
    }

    for (const keys of changes.deletes) {
      const limit = pkCols.length ? '' : ' LIMIT 1'
      stmts.push(`DELETE FROM ${fqTable} WHERE ${whereFromKeys(keys)}${limit}`)
    }

    if (!stmts.length) return { affected: 0, ms: 0 }
    if (this.running) throw new Error('当前连接有查询正在执行')
    this.running = true
    const start = performance.now()
    let affected = 0
    try {
      await this.ensureConnected(stmts[0])
      for (const sql of stmts) {
        const res = await this.execute(sql, '数据编辑', database, false, DISPLAYED)
        affected += res.rowCount
      }
      return { affected, ms: Math.round((performance.now() - start) * 1000) / 1000 }
    } finally {
      this.running = false
    }
  }

  async txAction(op: 'begin' | 'commit' | 'rollback'): Promise<{ inTransaction: boolean }> {
    const sqlMap = { begin: 'BEGIN', commit: 'COMMIT', rollback: 'ROLLBACK' }
    await this.querySingleOnSession(sqlMap[op], '数据编辑', 1)
    return { inTransaction: this.inTransaction }
  }

  async execDdl(database: string, sql: string): Promise<QueryResult> {
    if (this.running) throw new Error('当前连接有查询正在执行')
    this.running = true
    try {
      await this.ensureConnected(sql)
      if (database && database !== this.database) {
        await this.execute(`USE ${identifier(database)}`, '结构变更', this.database, false, 1)
      }
      let last: QueryResult | undefined
      for (const stmt of statements(sql, () => this.noBackslash)) {
        last = await this.execute(stmt, '结构变更', database || this.database, false, DISPLAYED)
      }
      if (!last) throw new Error('没有可执行的 DDL 语句')
      return last
    } finally {
      this.running = false
    }
  }

  async fetchAllRows(
    database: string,
    table: string,
    filters?: TableFilter[],
    sort?: TableSort
  ): Promise<{ columns: string[]; rows: Cell[][] }> {
    const where = buildWhereClause(filters)
    const order = buildOrderClause(sort)
    const sql = `SELECT * FROM ${identifier(database)}.${identifier(table)}${where}${order}`
    const res = await this.browse(sql, database, '导入导出', Infinity)
    return { columns: res.columns, rows: res.rows }
  }

  async dumpTableSql(
    database: string,
    table: string,
    opts: {
      includeStructure?: boolean
      includeData?: boolean
      filters?: TableFilter[]
      sort?: TableSort
    } = {}
  ): Promise<{ sql: string; rows: number }> {
    const includeStructure = opts.includeStructure !== false
    const includeData = opts.includeData !== false
    const lines: string[] = [
      `-- Navidog SQL Dump · ${database}.${table}`,
      `-- Generated at ${timestamp()}`,
      ''
    ]
    let totalRows = 0
    if (includeStructure) {
      const ddl = await this.objectDdl('table', table, database)
      lines.push(`DROP TABLE IF EXISTS ${identifier(table)};`)
      lines.push(ddl + ';')
      lines.push('')
    }
    if (includeData) {
      const { columns, rows } = await this.fetchAllRows(database, table, opts.filters, opts.sort)
      totalRows = rows.length
      if (rows.length) {
        const colList = columns.map(identifier).join(', ')
        const batchSize = 200
        for (let i = 0; i < rows.length; i += batchSize) {
          const slice = rows.slice(i, i + batchSize)
          const values = slice
            .map((r) => '(' + r.map((v) => sqlLiteral(v)).join(', ') + ')')
            .join(',\n  ')
          lines.push(`INSERT INTO ${identifier(table)} (${colList}) VALUES\n  ${values};`)
        }
        lines.push('')
      }
    }
    return { sql: lines.join('\n'), rows: totalRows }
  }

  async dumpDatabaseSql(
    database: string,
    opts: { includeStructure?: boolean; includeData?: boolean } = {}
  ): Promise<{ sql: string; rows: number }> {
    const tables = await this.listTables(database)
    const views = await this.listObjects('view', database)
    const lines: string[] = [
      `-- Navidog Database Dump · ${database}`,
      `-- Generated at ${timestamp()}`,
      `CREATE DATABASE IF NOT EXISTS ${identifier(database)};`,
      `USE ${identifier(database)};`,
      'SET FOREIGN_KEY_CHECKS = 0;',
      ''
    ]
    let totalRows = 0
    for (const t of tables) {
      const part = await this.dumpTableSql(database, t.name, opts)
      lines.push(part.sql)
      totalRows += part.rows
    }
    if (opts.includeStructure !== false) {
      for (const v of views) {
        const ddl = await this.objectDdl('view', v.name, database).catch(() => '')
        if (ddl) {
          lines.push(`DROP VIEW IF EXISTS ${identifier(v.name)};`)
          lines.push(ddl + ';')
          lines.push('')
        }
      }
    }
    lines.push('SET FOREIGN_KEY_CHECKS = 1;')
    return { sql: lines.join('\n'), rows: totalRows }
  }

  async importBatch(
    database: string,
    table: string,
    columns: string[],
    rows: Cell[][],
    source: HistorySource = '导入导出'
  ): Promise<{ imported: number; ms: number }> {
    if (!rows.length || !columns.length) return { imported: 0, ms: 0 }
    if (this.running) throw new Error('当前连接有查询正在执行')
    this.running = true
    const start = performance.now()
    const fqTable = `${identifier(database)}.${identifier(table)}`
    const colList = columns.map(identifier).join(', ')
    const batchSize = 200
    let imported = 0
    try {
      await this.ensureConnected(`INSERT INTO ${fqTable}`)
      for (let i = 0; i < rows.length; i += batchSize) {
        const slice = rows.slice(i, i + batchSize)
        const values = slice
          .map((r) => '(' + r.map((v) => sqlLiteral(v)).join(', ') + ')')
          .join(', ')
        const sql = `INSERT INTO ${fqTable} (${colList}) VALUES ${values}`
        await this.execute(sql, source, database, false, 1)
        imported += slice.length
      }
      return { imported, ms: Math.round(performance.now() - start) }
    } finally {
      this.running = false
    }
  }

  async runScript(
    database: string,
    script: string,
    source: HistorySource = '导入导出'
  ): Promise<{ executed: number; ms: number }> {
    if (this.running) throw new Error('当前连接有查询正在执行')
    this.running = true
    const start = performance.now()
    let executed = 0
    try {
      await this.ensureConnected(script.slice(0, 120))
      if (database && database !== this.database) {
        await this.execute(`USE ${identifier(database)}`, source, this.database, false, 1)
      }
      for (const sql of statements(script, () => this.noBackslash)) {
        await this.execute(sql, source, this.database || database, false, 1)
        executed++
      }
      return { executed, ms: Math.round(performance.now() - start) }
    } finally {
      this.running = false
    }
  }

  async cancel(): Promise<void> {
    if (!this.running || !this.session) return
    if (this.dead) {
      this.killed = true
      return
    }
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
      error,
      noBackslash: this.noBackslash
    })
    throw new Error(error)
  }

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
        error: '重新连接失败：' + message(cause),
        noBackslash: this.noBackslash
      })
      throw cause
    }
  }

  private async ensureConnected(input: string): Promise<boolean> {
    if (!this.dead) return false
    if (this.lost) {
      this.lost = false
      this.fail(input, LOST_TRANSACTION)
    }
    await this.reconnect(input)
    if (this.killed) this.fail(input, '已停止，语句未执行')
    return true
  }

  async explain(input: string): Promise<QueryResult> {
    const first = statements(input, () => this.noBackslash).next().value
    if (!first) throw new Error('请输入要解释的 SQL 语句')
    const sql = /^\s*EXPLAIN\b/i.test(first) ? first : `EXPLAIN ${first}`
    return this.query(sql)
  }

  async query(
    input: string,
    options?: { profile?: boolean; source?: HistorySource }
  ): Promise<QueryResult> {
    if (this.running) this.fail(input, '当前连接有查询正在执行')
    this.running = true
    const source = options?.source ?? '查询编辑器'
    try {
      const reconnected = await this.ensureConnected(input)
      if (options?.profile) {
        await this.execute('SET profiling = 1', '对象浏览', this.database, false, 1).catch(() => {})
      }
      let result: QueryResult | undefined
      const allResults: StatementResult[] = []
      const batch = statements(input, () => this.noBackslash)
      for (const sql of batch) {
        result = await this.execute(sql, source, this.database, false, DISPLAYED)
        allResults.push({
          sql,
          columns: result.columns,
          rows: result.rows,
          rowCount: result.rowCount,
          ms: result.ms,
          capped: result.rowCount > result.rows.length
        })
        if (this.checkDatabase) {
          const current = await this.execute('SELECT DATABASE()', '对象浏览', '', false, 1)
          this.database = String(current.rows[0][0] ?? '')
          this.checkDatabase = false
        }
        if (this.stopping && (await this.wasStopped())) {
          const remaining = [...batch].length
          if (remaining) throw new Error(`已停止，后续 ${remaining} 条未执行`)
        }
      }
      if (!result) throw new Error('请输入 SQL 语句')
      let profile: StatementResult | undefined
      if (options?.profile) {
        try {
          const prof = await this.execute('SHOW PROFILE', '对象浏览', this.database, false, 200)
          profile = {
            sql: 'SHOW PROFILE',
            columns: prof.columns,
            rows: prof.rows,
            rowCount: prof.rowCount,
            ms: prof.ms
          }
        } catch {
          // Profiling may be disabled or unsupported on some servers
        }
      }
      return {
        ...result,
        results: allResults,
        inTransaction: this.inTransaction,
        ...(reconnected ? { reconnected: true } : {}),
        ...(profile ? { profile } : {})
      }
    } finally {
      await this.stopping?.catch(() => {})
      this.stopping = undefined
      this.killed = false
      this.running = false
    }
  }

  private async execute(
    sql: string,
    source: HistorySource,
    database: string,
    pooled = false,
    keep = DISPLAYED
  ): Promise<QueryResult> {
    const time = timestamp()
    const start = performance.now()
    const result: QueryResult = { columns: [], rows: [], rowCount: 0, ms: 0 }
    let error: string | null = null
    const noBackslashAtExec = this.noBackslash
    try {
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
        if (source === '查询编辑器' && this.stopping && (await this.wasStopped()))
          throw new Error(STOPPED)
        if (source === '对象浏览' && !pooled) database = String(rows[0]?.[0] ?? '')
        Object.assign(result, { columns, rows, rowCount })
      } else if (header) {
        result.rowCount = header.affectedRows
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
        error,
        noBackslash: noBackslashAtExec
      })
    }
  }
}
