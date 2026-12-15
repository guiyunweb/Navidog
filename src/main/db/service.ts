import { mkdirSync, unlinkSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AutoJob,
  BackupRecord,
  Connection,
  ExportRequest,
  ExportResult,
  ImportRequest,
  ImportResult,
  MysqlOptions,
  Request
} from '../../shared/api'
import { credentials, type Credentials } from '../credentials'
import { identifier, MysqlDriver, sqlLiteral, testMysqlConnection, type Log } from './mysql'
import { exportSql, Store, timestamp } from './store'
import { buildCsv, buildJson, loadImportRows, previewImportFile } from './transfer'
import { buildXlsx } from './xlsx'

// Copy only public settings. Extra fields supplied over IPC must never reach storage.
function publicOptions(options: MysqlOptions): MysqlOptions {
  const {
    host,
    port,
    user,
    database,
    ssl,
    verifyCertificate,
    caPath,
    connectTimeout,
    group,
    color,
    ssh
  } = options
  if (!host.trim() || !user.trim() || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('请填写主机、用户和有效端口')
  const cleanSsh =
    ssh && ssh.enabled
      ? {
          enabled: true,
          host: (ssh.host ?? '').trim(),
          port: Number(ssh.port) || 22,
          user: (ssh.user ?? '').trim(),
          authType: ssh.authType === 'key' ? ('key' as const) : ('password' as const),
          ...(ssh.privateKeyPath?.trim() ? { privateKeyPath: ssh.privateKeyPath.trim() } : {})
        }
      : undefined
  return {
    host: host.trim(),
    port,
    user,
    database: (database ?? '').trim(),
    ssl: !!ssl,
    verifyCertificate: verifyCertificate !== false,
    ...(caPath?.trim() ? { caPath: caPath.trim() } : {}),
    ...(connectTimeout && Number(connectTimeout) > 0
      ? { connectTimeout: Number(connectTimeout) }
      : {}),
    ...(group?.trim() ? { group: group.trim() } : {}),
    ...(color ? { color } : {}),
    ...(cleanSsh ? { ssh: cleanSsh } : {})
  }
}

export class DatabaseService {
  private readonly store: Store
  private readonly drivers = new Map<number, Promise<MysqlDriver>>()
  private readonly locked = new Set<number>()
  private readonly backupDir: string
  private readonly scheduler?: ReturnType<typeof setInterval>
  private readonly runningJobs = new Set<number>()

  constructor(
    directory: string,
    private vault: Credentials = credentials(),
    enableScheduler = false
  ) {
    this.store = new Store(directory)
    this.backupDir = join(directory, 'backups')
    mkdirSync(this.backupDir, { recursive: true })
    if (enableScheduler) {
      this.scheduler = setInterval(() => void this.tickAutoJobs(), 30000)
      this.scheduler.unref?.()
    }
  }

  private async tickAutoJobs(): Promise<void> {
    const now = Date.now()
    for (const job of this.store.autoJobs()) {
      if (!job.enabled || this.runningJobs.has(job.id)) continue
      const last = job.lastRunAt ? Date.parse(job.lastRunAt.replace(' ', 'T')) : 0
      if (!last || now - last >= job.intervalMinutes * 60000) {
        await this.runAutoJob(job.id).catch(() => {})
      }
    }
  }

  private connections(): Connection[] {
    return this.store.connections().map((c) => ({
      ...c,
      connected: this.drivers.has(c.id),
      needsPassword: (c.needsPassword || this.locked.has(c.id)) && !this.drivers.has(c.id),
      needsSshSecret: Boolean(c.needsSshSecret && !this.drivers.has(c.id))
    }))
  }

  private log: Log = (entry) => {
    try {
      this.store.record(entry)
    } catch (cause) {
      console.error('历史日志写入失败', cause)
    }
  }

  private async connect(
    connection: Omit<Connection, 'id'>,
    password: () => Promise<string>,
    sshSecret: () => Promise<string>,
    sql?: string
  ): Promise<MysqlDriver> {
    const { name, mysql } = connection
    const driver = new MysqlDriver(name, mysql, password, sshSecret, this.log)
    const time = timestamp()
    const start = performance.now()
    try {
      await driver.connect()
      return driver
    } catch (cause) {
      this.log({
        time,
        connection: name,
        database: mysql.database,
        source: sql === undefined ? '连接' : '查询编辑器',
        sql: sql?.trim() ?? 'CONNECT',
        ms: Math.round(performance.now() - start),
        rowCount: 0,
        success: false,
        error: cause instanceof Error ? cause.message : String(cause)
      })
      await driver.close()
      throw cause
    }
  }

  private async encrypt(secret: string): Promise<Uint8Array> {
    const ciphertext = await this.vault({ op: 'encrypt', password: secret })
    if (typeof ciphertext === 'string') throw new Error('密码加密失败')
    return ciphertext
  }

  private async addMysql(
    name: string,
    mysql: MysqlOptions,
    password: string,
    sshSecret = ''
  ): Promise<Connection> {
    if (!name) throw new Error('请填写连接名')
    if (this.connections().some((c) => c.name === name)) throw new Error('连接名已存在')
    const driver = await this.connect(
      { name, mysql, needsPassword: false },
      async () => password,
      async () => sshSecret
    )
    try {
      const saved = this.store.add(
        name,
        mysql,
        await this.encrypt(password),
        mysql.ssh?.enabled ? await this.encrypt(sshSecret) : undefined
      )
      this.drivers.set(saved.id, Promise.resolve(driver))
      return { ...saved, connected: true }
    } catch (error) {
      await driver.close()
      throw error
    }
  }

  private async updateMysql(
    id: number,
    name: string,
    mysql: MysqlOptions,
    password?: string,
    sshSecret?: string
  ): Promise<Connection> {
    if (!name) throw new Error('请填写连接名')
    const existing = this.connection(id)
    if (this.connections().some((c) => c.id !== id && c.name === name)) {
      throw new Error('连接名已存在')
    }
    const wasOpen = this.drivers.has(id)
    const existingPwd =
      password !== undefined
        ? password
        : wasOpen
          ? await this.decryptStored(id, 'password').catch(() => undefined)
          : undefined
    const existingSsh =
      sshSecret !== undefined
        ? sshSecret
        : mysql.ssh?.enabled && wasOpen
          ? await this.decryptStored(id, 'ssh').catch(() => '')
          : ''

    // Close existing open driver first
    await this.disconnect(id)

    const pwdCipher = password !== undefined ? await this.encrypt(password) : undefined
    const sshCipher =
      sshSecret !== undefined
        ? await this.encrypt(sshSecret)
        : !mysql.ssh?.enabled
          ? new Uint8Array()
          : undefined

    const updated = this.store.update(id, name, mysql, pwdCipher, sshCipher)
    if (existingPwd !== undefined) {
      try {
        const driver = await this.connect(
          { name, mysql, needsPassword: false },
          async () => existingPwd,
          async () => existingSsh ?? ''
        )
        this.drivers.set(id, Promise.resolve(driver))
        this.locked.delete(id)
        return { ...updated, connected: true, needsPassword: false, needsSshSecret: false }
      } catch (err) {
        this.store.update(id, existing.name, existing.mysql)
        throw err
      }
    }
    return { ...updated, connected: false }
  }

  private async disconnect(id: number): Promise<void> {
    const existing = this.drivers.get(id)
    if (!existing) return
    this.drivers.delete(id)
    await existing.then(
      (d) => d.close().catch(() => {}),
      () => {}
    )
  }

  private async deleteConnection(id: number): Promise<void> {
    await this.disconnect(id)
    this.locked.delete(id)
    this.store.remove(id)
  }

  private connection(id: number): Connection {
    const connection = this.connections().find((c) => c.id === id)
    if (!connection) throw new Error('连接不存在')
    return connection
  }

  private async decryptStored(id: number, kind: 'password' | 'ssh'): Promise<string> {
    const ciphertext =
      kind === 'password' ? this.store.ciphertext(id) : this.store.sshCiphertext(id)
    if (!ciphertext) {
      if (kind === 'ssh') return ''
      throw new Error('请重新输入连接密码')
    }
    const secret = await this.vault({ op: 'decrypt', ciphertext })
    if (typeof secret !== 'string') throw new Error('密码解密失败')
    return secret
  }

  private async unlock(id: number, password: string, sshSecret = ''): Promise<Connection> {
    const connection = this.connection(id)
    if (!connection.needsPassword && !connection.needsSshSecret) throw new Error('连接无需解锁')
    if (this.drivers.has(id)) throw new Error('连接无需解锁')
    const opening = this.connect(
      connection,
      async () => password,
      async () => sshSecret
    )
    this.drivers.set(id, opening)
    try {
      await opening
      this.store.savePassword(
        id,
        await this.encrypt(password),
        connection.mysql.ssh?.enabled ? await this.encrypt(sshSecret) : undefined
      )
      this.locked.delete(id)
      return { ...connection, connected: true, needsPassword: false, needsSshSecret: false }
    } catch (cause) {
      this.drivers.delete(id)
      await opening.then(
        (driver) => driver.close(),
        () => {}
      )
      throw cause
    }
  }

  private driver(id: number, sql?: string): Promise<MysqlDriver> {
    const open = this.drivers.get(id)
    if (open) return open
    const connection = this.connection(id)
    if (connection.needsPassword) throw new Error('请重新输入连接密码')
    const opening = this.connect(
      connection,
      async () => {
        try {
          return await this.decryptStored(id, 'password')
        } catch (cause) {
          this.locked.add(id)
          throw cause
        }
      },
      async () => {
        if (!connection.mysql.ssh?.enabled) return ''
        try {
          return await this.decryptStored(id, 'ssh')
        } catch (cause) {
          this.locked.add(id)
          throw cause
        }
      },
      sql
    )
    this.drivers.set(id, opening)
    opening.catch((cause) => {
      this.drivers.delete(id)
      if ((cause as { errno?: number }).errno === 1045) this.locked.add(id)
    })
    return opening
  }

  private async use<T>(
    id: number,
    work: (driver: MysqlDriver) => Promise<T>,
    sql?: string
  ): Promise<T> {
    const opening = this.driver(id, sql)
    const driver = await opening
    try {
      return await work(driver)
    } catch (cause) {
      const denied = (cause as { errno?: number }).errno === 1045
      if (driver.broken || denied) {
        if (denied) this.locked.add(id)
        if (this.drivers.get(id) === opening) this.drivers.delete(id)
        await driver.close().catch(() => {})
      }
      throw cause
    }
  }

  private async exportData(req: ExportRequest): Promise<ExportResult> {
    if (!req.filePath) throw new Error('未指定导出路径')
    let buf: Buffer
    let rowCount: number

    if (req.mode === 'history') {
      const entries = this.store.history(req.historyFilter)
      rowCount = entries.length
      if (req.format === 'xlsx') {
        buf = buildXlsx(
          '历史日志',
          ['时间', '连接', '库', '来源', 'SQL', '耗时(ms)', '行数', '状态', '错误'],
          entries.map((e) => [
            e.time,
            e.connection,
            e.database,
            e.source,
            e.sql,
            e.ms,
            e.rowCount,
            e.success ? '成功' : '失败',
            e.error ?? ''
          ]),
          true
        )
      } else if (req.format === 'csv') {
        buf = buildCsv(
          ['时间', '连接', '库', '来源', 'SQL', '耗时(ms)', '行数', '状态', '错误'],
          entries.map((e) => [
            e.time,
            e.connection,
            e.database,
            e.source,
            e.sql,
            e.ms,
            e.rowCount,
            e.success ? '成功' : '失败',
            e.error ?? ''
          ]),
          { includeHeaders: req.includeHeaders, bom: req.bom }
        )
      } else if (req.format === 'json') {
        buf = Buffer.from(JSON.stringify(entries, null, 2), 'utf8')
      } else {
        buf = Buffer.from(exportSql(entries), 'utf8')
      }
    } else if (req.mode === 'database') {
      if (!req.id || !req.database) throw new Error('请选择连接和数据库')
      const dumped = await this.use(req.id, (d) =>
        d.dumpDatabaseSql(req.database!, {
          includeStructure: req.includeStructure,
          includeData: req.includeData
        })
      )
      buf = Buffer.from(dumped.sql, 'utf8')
      rowCount = dumped.rows
    } else if (req.mode === 'result') {
      const cols = req.columns ?? []
      const rows = req.rows ?? []
      rowCount = rows.length
      if (req.format === 'xlsx') {
        buf = buildXlsx('查询结果', cols, rows, req.includeHeaders !== false)
      } else if (req.format === 'csv') {
        buf = buildCsv(cols, rows, { includeHeaders: req.includeHeaders, bom: req.bom })
      } else if (req.format === 'json') {
        buf = buildJson(cols, rows)
      } else {
        const tbl = identifier(req.table || 'query_result')
        const colList = cols.map(identifier).join(', ')
        const stmts = rows.map(
          (r) =>
            `INSERT INTO ${tbl} (${colList}) VALUES (${r.map((v) => sqlLiteral(v)).join(', ')});`
        )
        buf = Buffer.from(stmts.join('\n') + '\n', 'utf8')
      }
    } else {
      // mode === 'table'
      if (!req.id || !req.database || !req.table) throw new Error('请选择连接、库和表')
      if (req.format === 'sql') {
        const dumped = await this.use(req.id, (d) =>
          d.dumpTableSql(req.database!, req.table!, {
            includeStructure: req.includeStructure,
            includeData: req.includeData,
            filters: req.filters,
            sort: req.sort
          })
        )
        buf = Buffer.from(dumped.sql, 'utf8')
        rowCount = dumped.rows
      } else {
        const data = await this.use(req.id, (d) =>
          d.fetchAllRows(req.database!, req.table!, req.filters, req.sort)
        )
        rowCount = data.rows.length
        if (req.format === 'xlsx') {
          buf = buildXlsx(req.table, data.columns, data.rows, req.includeHeaders !== false)
        } else if (req.format === 'csv') {
          buf = buildCsv(data.columns, data.rows, {
            includeHeaders: req.includeHeaders,
            bom: req.bom
          })
        } else {
          buf = buildJson(data.columns, data.rows)
        }
      }
    }

    await writeFile(req.filePath, buf)
    return { filePath: req.filePath, rows: rowCount, bytes: buf.length }
  }

  private async runImport(req: ImportRequest): Promise<ImportResult> {
    if (req.format === 'sql') {
      const script = await readFile(req.filePath, 'utf8')
      const res = await this.use(req.id, (d) => d.runScript(req.database, script, '导入导出'))
      return {
        imported: res.executed,
        failed: 0,
        ms: res.ms,
        message: `成功执行 ${res.executed} 条 SQL 语句`
      }
    }
    if (!req.table) throw new Error('请选择目标表')
    const { columns, rows } = await loadImportRows(req.filePath, req.format, {
      skipHeader: req.skipHeader,
      delimiter: req.delimiter,
      columnMap: req.columnMap
    })
    if (!columns.length || !rows.length) {
      return { imported: 0, failed: 0, ms: 0, message: '文件中没有可导入的数据行' }
    }
    const res = await this.use(req.id, (d) =>
      d.importBatch(req.database, req.table!, columns, rows, '导入导出')
    )
    return {
      imported: res.imported,
      failed: 0,
      ms: res.ms,
      message: `成功导入 ${res.imported} 行数据到 ${req.table}`
    }
  }

  private async createBackup(
    id: number,
    database: string,
    customName?: string
  ): Promise<BackupRecord> {
    const conn = this.connection(id)
    if (!database) throw new Error('请选择要备份的数据库')
    const createdAt = timestamp()
    const stamp = createdAt.replace(/[- :]/g, '')
    const safeDb = database.replace(/[^a-zA-Z0-9_-]/g, '_')
    const name = customName?.trim() || `${safeDb}_${stamp}`
    const filePath = join(this.backupDir, `${name.replace(/[^a-zA-Z0-9._-]/g, '_')}.sql`)
    const dumped = await this.use(id, (d) =>
      d.dumpDatabaseSql(database, { includeStructure: true, includeData: true })
    )
    const buf = Buffer.from(dumped.sql, 'utf8')
    await writeFile(filePath, buf)
    return this.store.addBackup({
      name,
      connectionId: id,
      connectionName: conn.name,
      database,
      filePath,
      size: buf.length,
      createdAt
    })
  }

  private async restoreBackup(backupId: number): Promise<{ executed: number; ms: number }> {
    const rec = this.store.backups().find((b) => b.id === backupId)
    if (!rec) throw new Error('备份记录不存在')
    const script = await readFile(rec.filePath, 'utf8')
    return this.use(rec.connectionId, (d) => d.runScript(rec.database, script, '备份还原'))
  }

  private deleteBackup(backupId: number): void {
    const removed = this.store.deleteBackup(backupId)
    if (removed) {
      try {
        unlinkSync(removed.filePath)
      } catch {
        // File may already be deleted
      }
    }
  }

  private async runAutoJob(id: number): Promise<AutoJob> {
    const job = this.store.autoJobs().find((j) => j.id === id)
    if (!job) throw new Error('自动运行任务不存在')
    this.runningJobs.add(id)
    try {
      if (job.kind === 'backup') {
        const rec = await this.createBackup(job.connectionId, job.database)
        return this.store.updateAutoJobStatus(id, 'ok', `已备份至 ${rec.name} (${rec.size} B)`)
      }
      const res = await this.use(job.connectionId, (d) =>
        d.query(job.database ? `USE ${identifier(job.database)};\n${job.sql}` : job.sql, {
          source: '自动运行'
        })
      )
      return this.store.updateAutoJobStatus(
        id,
        'ok',
        `执行成功 · ${res.rowCount} 行 · ${res.ms} ms`
      )
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : String(cause)
      return this.store.updateAutoJobStatus(id, 'error', msg)
    } finally {
      this.runningJobs.delete(id)
    }
  }

  async handle(request: Request): Promise<unknown> {
    switch (request.action) {
      case 'connections':
        return this.connections()
      case 'testMysql':
        return testMysqlConnection(
          publicOptions(request.options),
          request.password,
          request.sshSecret
        )
      case 'addMysql':
        return this.addMysql(
          request.name.trim(),
          publicOptions(request.options),
          request.password,
          request.sshSecret
        )
      case 'updateMysql':
        return this.updateMysql(
          request.id,
          request.name.trim(),
          publicOptions(request.options),
          request.password,
          request.sshSecret
        )
      case 'deleteConnection':
        return this.deleteConnection(request.id)
      case 'disconnect':
        return this.disconnect(request.id)
      case 'openConnection':
        return this.use(request.id, (d) => d.serverInfo())
      case 'connectionInfo':
        if (!this.drivers.has(request.id)) return { connected: false, version: '', sessions: 0 }
        return this.use(request.id, (d) => d.serverInfo())
      case 'databaseInfo':
        return this.use(request.id, (d) => d.databaseInfo(request.database))
      case 'unlock':
        return this.unlock(request.id, request.password, request.sshSecret)
      case 'listDatabases':
        return this.use(request.id, (d) => d.listDatabases())
      case 'currentDatabase':
        return (await this.driver(request.id)).database
      case 'listTables':
        return this.use(request.id, (d) => d.listTables(request.database))
      case 'listObjects':
        return this.use(request.id, (d) => d.listObjects(request.kind, request.database))
      case 'tableDetail':
        return this.use(request.id, (d) => d.tableDetail(request.database, request.table))
      case 'objectDdl':
        return this.use(request.id, (d) =>
          d.objectDdl(request.kind, request.name, request.database)
        )
      case 'schemaSummary':
        return this.use(request.id, (d) => d.schemaSummary(request.database))
      case 'erModel':
        return this.use(request.id, (d) => d.erModel(request.database))
      case 'cancel':
        return (await this.drivers.get(request.id))?.cancel()
      case 'query':
        return this.use(
          request.id,
          (d) => d.query(request.sql, { profile: request.profile }),
          request.sql
        )
      case 'explain':
        return this.use(request.id, (d) => d.explain(request.sql), request.sql)
      case 'openTable':
        return this.use(request.id, (d) => d.openTable(request.table, request.database))
      case 'tableData':
        return this.use(request.query.id, (d) => d.tableData(request.query))
      case 'applyTableChanges':
        return this.use(request.id, (d) =>
          d.applyTableChanges(request.database, request.table, request.changes)
        )
      case 'txAction':
        return this.use(request.id, (d) => d.txAction(request.op))
      case 'execDdl':
        return this.use(request.id, (d) => d.execDdl(request.database, request.sql), request.sql)
      case 'history':
        return this.store.history(request.filter)
      case 'exportHistory': {
        const entries = this.store.history(request.filter)
        if (request.format === 'xlsx') {
          return buildXlsx(
            '历史日志',
            ['时间', '连接', '库', '来源', 'SQL', '耗时(ms)', '行数', '状态', '错误'],
            entries.map((e) => [
              e.time,
              e.connection,
              e.database,
              e.source,
              e.sql,
              e.ms,
              e.rowCount,
              e.success ? '成功' : '失败',
              e.error ?? ''
            ]),
            true
          ).toString('base64')
        }
        return exportSql(entries)
      }
      case 'exportData':
        return this.exportData(request.request)
      case 'previewImport':
        return previewImportFile(request.filePath, request.format, request.delimiter)
      case 'runImport':
        return this.runImport(request.request)
      case 'savedQueries':
        return this.store.savedQueries()
      case 'saveQuery':
        return this.store.saveQuery(request.query)
      case 'deleteSavedQuery':
        return this.store.deleteSavedQuery(request.id)
      case 'backups':
        return this.store.backups(request.connectionId)
      case 'createBackup':
        return this.createBackup(request.id, request.database, request.name)
      case 'restoreBackup':
        return this.restoreBackup(request.backupId)
      case 'deleteBackup':
        return this.deleteBackup(request.backupId)
      case 'autoJobs':
        return this.store.autoJobs()
      case 'saveAutoJob':
        return this.store.saveAutoJob(request.job)
      case 'deleteAutoJob':
        return this.store.deleteAutoJob(request.id)
      case 'runAutoJob':
        return this.runAutoJob(request.id)
    }
  }

  async close(): Promise<void> {
    if (this.scheduler) clearInterval(this.scheduler)
    const results = await Promise.allSettled(
      [...this.drivers.values()].map((driver) =>
        driver.then(
          (d) => d.close(),
          () => {}
        )
      )
    )
    this.drivers.clear()
    this.store.close()
    const failed = results.find((r) => r.status === 'rejected')
    if (failed) throw failed.reason
  }
}
