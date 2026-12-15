import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Connection, MysqlOptions, Request } from '../../shared/api'
import { credentials, type Credentials } from '../credentials'
import { appDataGuard } from './app-data'
import { timestamp, type Driver, type Log } from './driver'
import { MysqlDriver } from './mysql'
import { SqliteDriver } from './sqlite'
import { exportSql, Store } from './store'

// Copy only public settings. Extra fields supplied over IPC must never reach storage.
function publicOptions(options: MysqlOptions): MysqlOptions {
  const { host, port, user, database, ssl, verifyCertificate } = options
  if (!host.trim() || !user.trim() || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('请填写主机、用户和有效端口')
  return {
    host: host.trim(),
    port,
    user,
    database: database.trim(),
    ssl: !!ssl,
    verifyCertificate: verifyCertificate !== false
  }
}

export class DatabaseService {
  private readonly store: Store
  private readonly drivers = new Map<number, Promise<Driver>>()
  // Saved MySQL passwords that failed to decrypt or log in: ask the user again.
  private readonly locked = new Set<number>()
  private readonly isAppData: (path: string) => boolean

  constructor(
    directory: string,
    private vault: Credentials = credentials()
  ) {
    this.store = new Store(directory)
    this.isAppData = appDataGuard(directory)
  }

  private connections(): Connection[] {
    return this.store.connections().map((c) =>
      c.mysql
        ? {
            ...c,
            needsPassword: (c.needsPassword || this.locked.has(c.id)) && !this.drivers.has(c.id)
          }
        : c
    )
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
    sql?: string,
    saved = false
  ): Promise<Driver> {
    const { name, path, mysql } = connection
    const driver = mysql
      ? new MysqlDriver(name, mysql, password, this.log)
      : new SqliteDriver(connection, this.log, this.isAppData)
    const time = timestamp()
    const start = performance.now()
    try {
      if (saved && !mysql && !existsSync(path)) throw new Error('数据库文件不存在：' + path)
      await driver.connect()
      return driver
    } catch (cause) {
      this.log({
        time,
        connection: name,
        database: mysql?.database ?? 'main',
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

  private async encrypt(password: string): Promise<Uint8Array> {
    const ciphertext = await this.vault({ op: 'encrypt', password })
    if (typeof ciphertext === 'string') throw new Error('密码加密失败')
    return ciphertext
  }

  private async addConnection(
    name: string,
    path: string,
    mysql?: MysqlOptions,
    password = ''
  ): Promise<Connection> {
    if (!name || (!mysql && !isAbsolute(path))) throw new Error('请填写连接名和绝对文件路径')
    if (this.connections().some((c) => c.name === name)) throw new Error('连接名已存在')
    const driver = await this.connect({ name, path, mysql }, async () => password)
    try {
      if (!mysql) await driver.listTables()
      const saved = this.store.add(
        name,
        path,
        mysql,
        mysql ? await this.encrypt(password) : undefined
      )
      this.drivers.set(saved.id, Promise.resolve(driver))
      return saved
    } catch (error) {
      await driver.close()
      throw error
    }
  }

  private connection(id: number): Connection {
    const connection = this.connections().find((c) => c.id === id)
    if (!connection) throw new Error('连接不存在')
    return connection
  }

  private async unlock(id: number, password: string): Promise<Connection> {
    const connection = this.connection(id)
    if (!connection.needsPassword || this.drivers.has(id)) throw new Error('连接无需解锁')
    const opening = this.connect(connection, async () => password)
    this.drivers.set(id, opening)
    try {
      await opening
      // Without a usable keyring the new password lives only in this session.
      this.store.savePassword(id, await this.encrypt(password))
      this.locked.delete(id)
      return { ...connection, needsPassword: false }
    } catch (cause) {
      this.drivers.delete(id)
      await opening.then(
        (driver) => driver.close(),
        () => {}
      )
      throw cause
    }
  }

  private driver(id: number, sql?: string): Promise<Driver> {
    const open = this.drivers.get(id)
    if (open) return open
    const connection = this.connection(id)
    if (connection.needsPassword) throw new Error('请重新输入连接密码')
    const opening = this.connect(
      connection,
      async () => {
        try {
          const ciphertext = this.store.ciphertext(id)
          if (!ciphertext) throw new Error('请重新输入连接密码')
          const password = await this.vault({ op: 'decrypt', ciphertext })
          if (typeof password !== 'string') throw new Error('密码解密失败')
          return password
        } catch (cause) {
          this.locked.add(id)
          throw cause
        }
      },
      sql,
      true
    )
    // Concurrent requests from the editor and tree must share a single session.
    this.drivers.set(id, opening)
    opening.catch((cause) => {
      this.drivers.delete(id)
      // ER_ACCESS_DENIED_ERROR: the saved password no longer works.
      if ((cause as { errno?: number }).errno === 1045) this.locked.add(id)
    })
    return opening
  }

  // Drop a driver that cannot reconnect, or whose saved password stopped working
  // (ER_ACCESS_DENIED_ERROR), so the user can unlock it with a new password.
  private async use<T>(id: number, work: (driver: Driver) => Promise<T>, sql?: string): Promise<T> {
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

  async handle(request: Request): Promise<unknown> {
    switch (request.action) {
      case 'connections':
        return this.connections()
      case 'addConnection':
        return this.addConnection(request.name.trim(), request.path)
      case 'addMysql':
        return this.addConnection(
          request.name.trim(),
          '',
          publicOptions(request.options),
          request.password
        )
      case 'unlock':
        return this.unlock(request.id, request.password)
      case 'listDatabases':
        return this.use(request.id, (d) => d.listDatabases())
      case 'currentDatabase':
        return (await this.driver(request.id)).database
      case 'listTables':
        return this.use(request.id, (d) => d.listTables(request.database))
      case 'cancel':
        return (await this.drivers.get(request.id))?.cancel?.()
      case 'query':
        return this.use(request.id, (d) => d.query(request.sql), request.sql)
      case 'openTable':
        return this.use(request.id, (d) => d.openTable(request.table, request.database))
      case 'history':
        return this.store.history(request.filter)
      case 'exportHistory':
        return exportSql(
          this.store.history(request.filter),
          new Set(
            this.store
              .connections()
              .filter((c) => c.mysql)
              .map((c) => c.name)
          )
        )
    }
  }

  async close(): Promise<void> {
    // Close every connection even if one is still failing to open, then the history store.
    const results = await Promise.allSettled(
      // A connection that never opened has nothing to close.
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
