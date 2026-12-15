import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type {
  AutoJob,
  BackupRecord,
  Connection,
  HistoryCategory,
  HistoryEntry,
  HistoryFilter,
  MysqlOptions,
  SavedQuery
} from '../../shared/api'

export function timestamp(date = new Date()): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
}

function classifySql(sql: string): 'read' | 'write' | 'ddl' {
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\/|--[^\r\n]*|#[^\r\n]*/g, ' ')
    .trim()
    .toUpperCase()
  if (/^(CREATE|ALTER|DROP|TRUNCATE|RENAME)\b/.test(stripped)) return 'ddl'
  if (/^(INSERT|UPDATE|DELETE|REPLACE|LOAD)\b/.test(stripped)) return 'write'
  return 'read'
}

function rangeCutoff(range: HistoryFilter['range']): string | null {
  if (!range || range === 'all') return null
  const now = new Date()
  if (range === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0)
    return timestamp(start)
  }
  const days = range === '7d' ? 7 : 30
  return timestamp(new Date(now.getTime() - days * 86400 * 1000))
}

export class Store {
  private db: DatabaseSync

  constructor(directory: string) {
    this.db = new DatabaseSync(join(directory, 'navidog.db'))
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS connections (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, path TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS mysql_connections (
        id INTEGER PRIMARY KEY REFERENCES connections(id),
        options TEXT NOT NULL,
        password BLOB,
        ssh_secret BLOB
      );
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY, time TEXT NOT NULL, connection TEXT NOT NULL,
        database TEXT NOT NULL, source TEXT NOT NULL, sql TEXT NOT NULL,
        ms REAL NOT NULL, rowCount INTEGER NOT NULL, success INTEGER NOT NULL,
        error TEXT, no_backslash INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS saved_queries (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, connection_id INTEGER,
        database TEXT NOT NULL DEFAULT '', sql TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS backups (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, connection_id INTEGER NOT NULL,
        connection_name TEXT NOT NULL, database TEXT NOT NULL, file_path TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auto_jobs (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, connection_id INTEGER NOT NULL,
        database TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, sql TEXT NOT NULL DEFAULT '',
        interval_minutes INTEGER NOT NULL DEFAULT 60, enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT, last_status TEXT, last_message TEXT
      );
    `)
    this.migrate()
  }

  private migrate(): void {
    const ensureCol = (table: string, col: string, def: string): void => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
      if (!cols.some((c) => c.name === col)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`)
      }
    }
    ensureCol('mysql_connections', 'ssh_secret', 'BLOB')
    ensureCol('history', 'no_backslash', 'INTEGER NOT NULL DEFAULT 0')
  }

  close(): void {
    this.db.close()
  }

  connections(): Connection[] {
    const rows = this.db
      .prepare(
        `
      SELECT c.id, c.name, m.options, m.password IS NULL AS locked, m.ssh_secret IS NULL AS ssh_locked
      FROM connections c INNER JOIN mysql_connections m ON c.id = m.id ORDER BY c.id
    `
      )
      .all()
    return rows.map(({ id, name, options, locked, ssh_locked }) => {
      const mysql = JSON.parse(String(options)) as MysqlOptions
      const sshEnabled = !!mysql.ssh?.enabled
      return {
        id: Number(id),
        name: String(name),
        mysql,
        needsPassword: Boolean(locked),
        needsSshSecret: sshEnabled ? Boolean(ssh_locked) : false
      }
    })
  }

  ciphertext(id: number): Uint8Array | undefined {
    return this.db.prepare('SELECT password FROM mysql_connections WHERE id = ?').get(id)
      ?.password as Uint8Array | undefined
  }

  sshCiphertext(id: number): Uint8Array | undefined {
    return this.db.prepare('SELECT ssh_secret FROM mysql_connections WHERE id = ?').get(id)
      ?.ssh_secret as Uint8Array | undefined
  }

  // An empty ciphertext (no keyring) clears the stale one: the user must enter it next time.
  savePassword(id: number, ciphertext: Uint8Array, sshCiphertext?: Uint8Array): void {
    if (sshCiphertext !== undefined) {
      this.db
        .prepare('UPDATE mysql_connections SET password = ?, ssh_secret = ? WHERE id = ?')
        .run(ciphertext.length ? ciphertext : null, sshCiphertext.length ? sshCiphertext : null, id)
    } else {
      this.db
        .prepare('UPDATE mysql_connections SET password = ? WHERE id = ?')
        .run(ciphertext.length ? ciphertext : null, id)
    }
  }

  add(
    name: string,
    mysql: MysqlOptions,
    ciphertext: Uint8Array,
    sshCiphertext?: Uint8Array
  ): Connection {
    this.db.exec('BEGIN')
    try {
      const { lastInsertRowid } = this.db
        .prepare("INSERT INTO connections(name, path) VALUES (?, '')")
        .run(name)
      const id = Number(lastInsertRowid)
      this.db
        .prepare(
          'INSERT INTO mysql_connections(id, options, password, ssh_secret) VALUES (?, ?, ?, ?)'
        )
        .run(
          id,
          JSON.stringify(mysql),
          ciphertext.length ? ciphertext : null,
          sshCiphertext?.length ? sshCiphertext : null
        )
      this.db.exec('COMMIT')
      return { id, name, mysql, needsPassword: false, needsSshSecret: false }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  update(
    id: number,
    name: string,
    mysql: MysqlOptions,
    ciphertext?: Uint8Array,
    sshCiphertext?: Uint8Array
  ): Connection {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE connections SET name = ? WHERE id = ?').run(name, id)
      this.db
        .prepare('UPDATE mysql_connections SET options = ? WHERE id = ?')
        .run(JSON.stringify(mysql), id)
      if (ciphertext !== undefined) {
        this.db
          .prepare('UPDATE mysql_connections SET password = ? WHERE id = ?')
          .run(ciphertext.length ? ciphertext : null, id)
      }
      if (sshCiphertext !== undefined) {
        this.db
          .prepare('UPDATE mysql_connections SET ssh_secret = ? WHERE id = ?')
          .run(sshCiphertext.length ? sshCiphertext : null, id)
      }
      this.db.exec('COMMIT')
      const saved = this.connections().find((c) => c.id === id)
      if (!saved) throw new Error('连接不存在')
      return saved
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  remove(id: number): void {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM mysql_connections WHERE id = ?').run(id)
      this.db.prepare('DELETE FROM connections WHERE id = ?').run(id)
      this.db.prepare('DELETE FROM auto_jobs WHERE connection_id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  record(entry: Omit<HistoryEntry, 'id'>): void {
    this.db
      .prepare(
        `INSERT INTO history(time, connection, database, source, sql, ms, rowCount, success, error, no_backslash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        entry.error,
        Number(Boolean(entry.noBackslash))
      )
  }

  history(filter: HistoryFilter = {}): HistoryEntry[] {
    const cutoff = rangeCutoff(filter.range)
    const rows = this.db
      .prepare(
        `SELECT id, time, connection, database, source, sql, ms, rowCount, success, error, no_backslash
      FROM history
      WHERE ($success IS NULL OR success = $success)
      AND ($connection IS NULL OR connection = $connection)
      AND ($cutoff IS NULL OR time >= $cutoff)
      AND instr(lower(sql || ' ' || connection || ' ' || ifnull(error, '')), lower($search)) > 0
      ORDER BY id DESC`
      )
      .all({
        $success:
          filter.category === 'error'
            ? 0
            : filter.success === undefined
              ? null
              : Number(filter.success),
        $connection: filter.connection ?? null,
        $cutoff: cutoff,
        $search: filter.search ?? ''
      })
    const entries = rows.map(
      (row) =>
        ({
          id: Number(row.id),
          time: String(row.time),
          connection: String(row.connection),
          database: String(row.database),
          source: String(row.source) as HistoryEntry['source'],
          sql: String(row.sql),
          ms: Number(row.ms),
          rowCount: Number(row.rowCount),
          success: Boolean(row.success),
          error: row.error == null ? null : String(row.error),
          noBackslash: Boolean(row.no_backslash)
        }) satisfies HistoryEntry
    )
    const cat: HistoryCategory = filter.category ?? 'all'
    if (cat === 'all' || cat === 'error') return entries
    return entries.filter((e) => e.success && classifySql(e.sql) === cat)
  }

  savedQueries(): SavedQuery[] {
    const rows = this.db
      .prepare(
        'SELECT id, name, connection_id, database, sql, updated_at FROM saved_queries ORDER BY updated_at DESC, id DESC'
      )
      .all()
    return rows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      connectionId: r.connection_id == null ? null : Number(r.connection_id),
      database: String(r.database),
      sql: String(r.sql),
      updatedAt: String(r.updated_at)
    }))
  }

  saveQuery(q: Omit<SavedQuery, 'id' | 'updatedAt'> & { id?: number }): SavedQuery {
    const updatedAt = timestamp()
    if (q.id) {
      this.db
        .prepare(
          'UPDATE saved_queries SET name = ?, connection_id = ?, database = ?, sql = ?, updated_at = ? WHERE id = ?'
        )
        .run(q.name, q.connectionId, q.database, q.sql, updatedAt, q.id)
      return { id: q.id, ...q, updatedAt }
    }
    const { lastInsertRowid } = this.db
      .prepare(
        'INSERT INTO saved_queries(name, connection_id, database, sql, updated_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(q.name, q.connectionId, q.database, q.sql, updatedAt)
    return { id: Number(lastInsertRowid), ...q, updatedAt }
  }

  deleteSavedQuery(id: number): void {
    this.db.prepare('DELETE FROM saved_queries WHERE id = ?').run(id)
  }

  backups(connectionId?: number): BackupRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, connection_id, connection_name, database, file_path, size, created_at
         FROM backups WHERE ($cid IS NULL OR connection_id = $cid) ORDER BY id DESC`
      )
      .all({ $cid: connectionId ?? null })
    return rows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      connectionId: Number(r.connection_id),
      connectionName: String(r.connection_name),
      database: String(r.database),
      filePath: String(r.file_path),
      size: Number(r.size),
      createdAt: String(r.created_at)
    }))
  }

  addBackup(record: Omit<BackupRecord, 'id'>): BackupRecord {
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO backups(name, connection_id, connection_name, database, file_path, size, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.name,
        record.connectionId,
        record.connectionName,
        record.database,
        record.filePath,
        record.size,
        record.createdAt
      )
    return { id: Number(lastInsertRowid), ...record }
  }

  deleteBackup(id: number): BackupRecord | undefined {
    const existing = this.backups().find((b) => b.id === id)
    this.db.prepare('DELETE FROM backups WHERE id = ?').run(id)
    return existing
  }

  autoJobs(): AutoJob[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, connection_id, database, kind, sql, interval_minutes, enabled,
                last_run_at, last_status, last_message
         FROM auto_jobs ORDER BY id DESC`
      )
      .all()
    return rows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      connectionId: Number(r.connection_id),
      database: String(r.database),
      kind: String(r.kind) as AutoJob['kind'],
      sql: String(r.sql),
      intervalMinutes: Number(r.interval_minutes),
      enabled: Boolean(r.enabled),
      lastRunAt: r.last_run_at == null ? null : String(r.last_run_at),
      lastStatus: r.last_status == null ? null : (String(r.last_status) as 'ok' | 'error'),
      lastMessage: r.last_message == null ? null : String(r.last_message)
    }))
  }

  saveAutoJob(
    job: Omit<AutoJob, 'id' | 'lastRunAt' | 'lastStatus' | 'lastMessage'> & { id?: number }
  ): AutoJob {
    if (job.id) {
      this.db
        .prepare(
          `UPDATE auto_jobs SET name = ?, connection_id = ?, database = ?, kind = ?, sql = ?,
           interval_minutes = ?, enabled = ? WHERE id = ?`
        )
        .run(
          job.name,
          job.connectionId,
          job.database,
          job.kind,
          job.sql,
          Math.max(1, Math.round(job.intervalMinutes)),
          Number(job.enabled),
          job.id
        )
      return this.autoJobs().find((j) => j.id === job.id)!
    }
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO auto_jobs(name, connection_id, database, kind, sql, interval_minutes, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        job.name,
        job.connectionId,
        job.database,
        job.kind,
        job.sql,
        Math.max(1, Math.round(job.intervalMinutes)),
        Number(job.enabled)
      )
    return this.autoJobs().find((j) => j.id === Number(lastInsertRowid))!
  }

  updateAutoJobStatus(id: number, status: 'ok' | 'error', message: string): AutoJob {
    this.db
      .prepare(
        'UPDATE auto_jobs SET last_run_at = ?, last_status = ?, last_message = ? WHERE id = ?'
      )
      .run(timestamp(), status, message, id)
    return this.autoJobs().find((j) => j.id === id)!
  }

  deleteAutoJob(id: number): void {
    this.db.prepare('DELETE FROM auto_jobs WHERE id = ?').run(id)
  }
}

function comment(text: string): string {
  return text
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map((line) => '-- ' + line)
    .join('\n')
}

// MySQL: "#" and "-- " start comments; quotes take backslash escapes unless NO_BACKSLASH_ESCAPES.
const mysqlTokensEscaped =
  /#[^\r\n]*|--(?=\s|$)[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:\\[\s\S]|''|[^'\\])*(?:'|$)|"(?:\\[\s\S]|""|[^"\\])*(?:"|$)|`(?:``|[^`])*(?:`|$)|;|[^\s'"`;/#-]+|./g
const mysqlTokensNoBackslash =
  /#[^\r\n]*|--(?=\s|$)[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|`(?:``|[^`])*(?:`|$)|;|[^\s'"`;/#-]+|./g

function terminate(sql: string, noBackslash = false): string {
  let last = ''
  let openBlock = false
  const regex = noBackslash ? mysqlTokensNoBackslash : mysqlTokensEscaped
  for (const [token] of sql.matchAll(regex)) {
    if (token.startsWith('--') || token.startsWith('#')) continue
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
      const body = entry.success ? terminate(sql, entry.noBackslash) : comment(sql)
      return comment(header) + '\n' + body + '\n'
    })
    .join('\n')
}
