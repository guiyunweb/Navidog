import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Connection, Request } from '../../shared/api'
import { SqliteDriver } from './sqlite'
import { exportSql, Store } from './store'

export class DatabaseService {
  private readonly store: Store
  private readonly drivers = new Map<number, SqliteDriver>()

  constructor(directory: string) {
    this.store = new Store(directory)
  }

  private connect(connection: Pick<Connection, 'name' | 'path'>): SqliteDriver {
    const driver = new SqliteDriver(connection, (entry) => this.store.record(entry))
    driver.connect()
    return driver
  }

  private addConnection(name: string, path: string): Connection {
    if (!name || !isAbsolute(path)) throw new Error('请填写连接名和绝对文件路径')
    if (this.store.connections().some((c) => c.name === name)) throw new Error('连接名已存在')
    const driver = this.connect({ name, path })
    try {
      driver.listTables()
      const saved = this.store.add(name, path)
      this.drivers.set(saved.id, driver)
      return saved
    } catch (error) {
      driver.close()
      throw error
    }
  }

  private driver(id: number): SqliteDriver {
    const open = this.drivers.get(id)
    if (open) return open
    const connection = this.store.connections().find((c) => c.id === id)
    if (!connection) throw new Error('连接不存在')
    // Never silently create an empty database when a saved file was moved or deleted.
    if (!existsSync(connection.path)) throw new Error('数据库文件不存在：' + connection.path)
    const driver = this.connect(connection)
    this.drivers.set(id, driver)
    return driver
  }

  handle(request: Request): unknown {
    switch (request.action) {
      case 'connections':
        return this.store.connections()
      case 'addConnection':
        return this.addConnection(request.name.trim(), request.path)
      case 'listDatabases':
        return this.driver(request.id).listDatabases()
      case 'listTables':
        return this.driver(request.id).listTables()
      case 'query':
        return this.query(request.id, request.sql)
      case 'openTable':
        return this.driver(request.id).openTable(request.table)
      case 'history':
        return this.store.history(request.filter)
      case 'exportHistory':
        return exportSql(this.store.history(request.filter))
    }
  }

  private query(id: number, sql: string): unknown {
    let driver: SqliteDriver
    try {
      driver = this.driver(id)
    } catch (cause) {
      // The statement never reached the database, but the user's attempt still belongs in history.
      const name = this.store.connections().find((c) => c.id === id)?.name ?? '#' + id
      const error = cause instanceof Error ? cause.message : String(cause)
      try {
        this.store.record({
          time: new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 19)
            .replace('T', ' '),
          connection: name,
          database: 'main',
          source: '查询编辑器',
          sql: sql.trim(),
          ms: 0,
          rowCount: 0,
          success: false,
          error
        })
      } catch (logError) {
        console.error('历史日志写入失败', logError)
      }
      throw cause
    }
    return driver.query(sql)
  }

  close(): void {
    this.drivers.forEach((driver) => driver.close())
    this.drivers.clear()
    this.store.close()
  }
}
