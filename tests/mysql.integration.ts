import { afterAll, beforeAll, expect, test } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseService } from '../src/main/db/service'
import type { Connection, HistoryEntry, QueryResult } from '../src/shared/api'

const directory = mkdtempSync(join(process.cwd(), 'node_modules', 'navidog-mysql-'))
const service = new DatabaseService(directory)
const password = process.env.NAVIDOG_MYSQL_PASSWORD!
const options = {
  host: '127.0.0.1',
  port: Number(process.env.NAVIDOG_MYSQL_PORT),
  user: 'root',
  database: 'mysql',
  ssl: false,
  verifyCertificate: true
}
let id: number
const run = (sql: string): Promise<QueryResult> =>
  service.handle({ action: 'query', id, sql }) as Promise<QueryResult>
const history = (): Promise<HistoryEntry[]> =>
  service.handle({ action: 'history' }) as Promise<HistoryEntry[]>
beforeAll(async () => {
  const connection = (await service.handle({
    action: 'addMysql',
    name: 'local',
    options,
    password
  })) as Connection
  id = connection.id
  await run('CREATE DATABASE sample')
  await run(
    'CREATE TABLE sample.exact_values (n BIGINT, price DECIMAL(30,10), d DATE, dt DATETIME(6), ts TIMESTAMP(6), data JSON, b BLOB)'
  )
  await run(`INSERT INTO sample.exact_values VALUES (9007199254740993, 12345678901234567890.1234567890,
    '2026-12-15', '2026-12-15 12:34:56.123456', '2026-12-15 12:34:56.000007',
    '{"n": 9007199254740993}', X'00ff80')`)
})
afterAll(async () => {
  try {
    await service.close()
    const bytes = readFileSync(join(directory, 'navidog.db'))
    expect(bytes.includes(password)).toBe(false)
    expect(bytes.includes(Buffer.from(password, 'utf16le'))).toBe(false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
test('tracks the session database following USE', async () => {
  const result = await run('USE mysql; USE /* ; */ `sample`; SELECT DATABASE()')
  expect(result.rows).toEqual([['sample']])
  expect((await history())[1]).toMatchObject({ database: 'mysql', sql: 'USE /* ; */ `sample`;' })
  expect(await service.handle({ action: 'currentDatabase', id })).toBe('sample')
  expect((await history())[0]).toMatchObject({ database: 'sample', success: true })
})
test('preserves BIGINT', async () => {
  expect((await run('SELECT CAST(9007199254740993 AS SIGNED)')).rows).toEqual([
    ['9007199254740993']
  ])
})

test('returns DECIMAL(30,10), DATE, DATETIME(6) and TIMESTAMP(6) as server strings', async () => {
  const result = await run('SELECT price, d, dt, ts FROM sample.exact_values')
  expect(result.rows).toEqual([
    [
      '12345678901234567890.1234567890',
      '2026-12-15',
      '2026-12-15 12:34:56.123456',
      '2026-12-15 12:34:56.000007'
    ]
  ])
})

test('keeps JSON text, duplicate column names, binary bytes and NULL', async () => {
  expect(await run('SELECT data AS x, b AS x, NULL AS x FROM sample.exact_values')).toMatchObject({
    columns: ['x', 'x', 'x'],
    rows: [['{"n": 9007199254740993}', "X'00ff80'", null]]
  })
})

test('logs metadata and previews from another schema without changing the session', async () => {
  await run('USE mysql; SET @marker = "retained"')
  await run('CREATE TABLE sample.`a``b`(v VARCHAR(4))')
  await run("INSERT INTO sample.`a``b` VALUES('test')")
  expect(await service.handle({ action: 'listDatabases', id })).toContain('sample')
  expect(await service.handle({ action: 'listTables', id, database: 'sample' })).toContainEqual(
    expect.objectContaining({ name: 'a`b', engine: 'InnoDB' })
  )
  expect(
    await service.handle({ action: 'openTable', id, database: 'sample', table: 'a`b' })
  ).toMatchObject({ rows: [['test']] })
  const entries = await history()
  expect(entries[0]).toMatchObject({
    source: '打开表',
    database: 'sample',
    success: true,
    rowCount: 1
  })
  expect(entries[1]).toMatchObject({
    source: '对象浏览',
    database: 'sample',
    success: true
  })
  expect(entries[1].sql).toContain('information_schema.TABLES')
  expect(entries[2]).toMatchObject({ source: '对象浏览', success: true, sql: 'SHOW DATABASES' })
  expect((await run('SELECT DATABASE(), @marker')).rows).toEqual([['mysql', 'retained']])
})

test('keeps transactions on the editor session and isolates tree previews', async () => {
  await run('CREATE TABLE sample.tx(v INT); BEGIN; INSERT INTO sample.tx VALUES(42)')
  expect((await run('SELECT v FROM sample.tx')).rows).toEqual([[42]])
  expect(
    await service.handle({ action: 'openTable', id, database: 'sample', table: 'tx' })
  ).toMatchObject({ rows: [] })
  await run('ROLLBACK')
  expect((await run('SELECT v FROM sample.tx')).rows).toEqual([])
})

test('logs each statement and stops on the first failure across comments and quoted separators', async () => {
  const good = "SELECT 'a;''b' AS `c;``d`, \"e;f\" /* ; */;"
  const bad = "-- ;\n# ;\nSELECT 'bad;statement' FROM missing_table;"
  const count = (await history()).length
  await expect(run('USE sample; ' + good + ' ' + bad + ' SELECT 99')).rejects.toThrow(
    /missing_table/
  )
  const entries = await history()
  expect(entries).toHaveLength(count + 3)
  expect(entries[0]).toMatchObject({
    database: 'sample',
    source: '查询编辑器',
    sql: bad,
    success: false,
    error: expect.stringContaining('missing_table')
  })
  expect(entries[1]).toMatchObject({
    database: 'sample',
    source: '查询编辑器',
    sql: good,
    success: true,
    rowCount: 1
  })
  expect(entries[2]).toMatchObject({ sql: 'USE sample;', success: true })
})

test('failed USE retains the prior schema and logs the error', async () => {
  await run('USE sample')
  await expect(run('USE absent_database')).rejects.toThrow(/Unknown database/)
  expect((await history())[0]).toMatchObject({ database: 'sample', success: false })
  expect((await run('SELECT DATABASE()')).rows).toEqual([['sample']])
  expect((await history())[0].database).toBe('sample')
})

test('wrong password logs exactly one failure and creates no connection', async () => {
  const count = (await history()).length
  await expect(
    service.handle({ action: 'addMysql', name: 'wrong', options, password: password + 'wrong' })
  ).rejects.toThrow(/Access denied/)
  const entries = await history()
  expect(entries).toHaveLength(count + 1)
  expect(entries[0]).toMatchObject({
    source: '连接',
    connection: 'wrong',
    success: false,
    error: expect.stringMatching(/Access denied/)
  })
  expect(await service.handle({ action: 'connections' })).toHaveLength(1)
})

test('failed initial database selection is logged', async () => {
  await expect(
    service.handle({
      action: 'addMysql',
      name: 'missing',
      options: { ...options, database: 'absent_database' },
      password
    })
  ).rejects.toThrow(/Unknown database/)
  expect((await history())[0]).toMatchObject({
    source: '连接',
    database: 'absent_database',
    success: false
  })
})

test('connection replies and navidog.db never contain the plaintext password, prompts again on restart', async () => {
  const connections = await service.handle({ action: 'connections' })
  expect(connections).toEqual([
    {
      id,
      name: 'local',
      mysql: options,
      needsPassword: false,
      needsSshSecret: false,
      connected: true
    }
  ])
  const reopened = new DatabaseService(directory)
  try {
    expect(await reopened.handle({ action: 'connections' })).toEqual([
      {
        id,
        name: 'local',
        mysql: options,
        needsPassword: true,
        needsSshSecret: false,
        connected: false
      }
    ])
    const unlocked = await reopened.handle({ action: 'unlock', id, password })
    expect([unlocked]).toEqual(connections)
    expect(await reopened.handle({ action: 'query', id, sql: 'SELECT DATABASE()' })).toMatchObject({
      rows: [['mysql']]
    })
  } finally {
    await reopened.close()
  }
  expect(readFileSync(join(directory, 'navidog.db')).includes(password)).toBe(false)
})

test('uses the actual schema when server-side schema tracking is off', async () => {
  await run('USE mysql; SET SESSION session_track_schema = OFF')
  try {
    const result = await run('/* comment */ USE sample; SELECT DATABASE()')
    expect(result.rows).toEqual([['sample']])
    expect((await history())[0]).toMatchObject({ database: 'sample', sql: 'SELECT DATABASE()' })
    expect((await history())[1]).toMatchObject({
      database: 'sample',
      source: '对象浏览',
      sql: 'SELECT DATABASE()'
    })
  } finally {
    await run('SET SESSION session_track_schema = ON')
  }
})

test('KILL QUERY interrupts SELECT SLEEP(30) within three seconds and logs one failure', async () => {
  const sql = 'SELECT SLEEP(30)'
  const result = run(sql).then(
    () => 'unexpected success',
    (e: Error) => e.message
  )
  await new Promise((resolve) => setTimeout(resolve, 250))
  const start = performance.now()
  await service.handle({ action: 'cancel', id })
  const message = await Promise.race([
    result,
    new Promise<string>((resolve) => setTimeout(() => resolve('stop timed out'), 3000))
  ])
  expect(message).toMatch(/interrupt/i)
  expect(performance.now() - start).toBeLessThan(3000)
  const entries = (await history()).filter((row) => row.sql === sql)
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ success: false, error: message })
  expect((await run('SELECT 1')).rows).toEqual([['1']])
})

import { createConnection } from 'mysql2/promise'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { credentials } from '../src/main/credentials'
import type { safeStorage } from 'electron'

function admin(): ReturnType<typeof createConnection> {
  return createConnection({
    host: options.host,
    port: options.port,
    user: 'root',
    password,
    allowPublicKeyRetrieval: true
  })
}

async function add(db: DatabaseService, settings = options, secret = password): Promise<number> {
  const saved = (await db.handle({
    action: 'addMysql',
    name: 'test',
    options: settings,
    password: secret
  })) as Connection
  return saved.id
}

function query(db: DatabaseService, id: number, sql: string): Promise<QueryResult> {
  return db.handle({ action: 'query', id, sql }) as Promise<QueryResult>
}

// Substitute only Electron's OS keyring. All storage and credential code is real.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function keyring() {
  const key = randomBytes(32)
  return {
    available: true,
    decryptions: 0,
    isEncryptionAvailable() {
      return this.available
    },
    getSelectedStorageBackend() {
      return 'gnome_libsecret'
    },
    encryptString(value: string) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      return Buffer.concat([iv, cipher.update(value), cipher.final(), cipher.getAuthTag()])
    },
    decryptString(bytes: Buffer) {
      this.decryptions++
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(-16))
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString()
    }
  }
}

async function isolated(
  work: (
    db: DatabaseService,
    dir: string,
    storage: ReturnType<typeof keyring>,
    reopen: () => Promise<DatabaseService>
  ) => Promise<void>
): Promise<void> {
  const dir = mkdtempSync(join(process.cwd(), 'node_modules', 'navidog-private-'))
  const storage = keyring()
  const open = (): DatabaseService =>
    new DatabaseService(dir, credentials(storage as unknown as typeof safeStorage))
  let db = open()
  try {
    await work(db, dir, storage, async () => {
      await db.close()
      db = open()
      return db
    })
  } finally {
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('14 encrypts on disk and decrypts after restart for a real login', async () => {
  await isolated(async (db, dir, storage, reopen) => {
    const id = await add(db)
    db = await reopen()
    const file = join(dir, 'navidog.db')
    const raw = new DatabaseSync(file, { readOnly: true })
    try {
      const encrypted = raw.prepare('SELECT password FROM mysql_connections').get()?.password
      expect(encrypted).toBeInstanceOf(Uint8Array)
      expect((encrypted as Uint8Array).length).toBeGreaterThan(password.length)
    } finally {
      raw.close()
    }
    expect(await query(db, id, 'SELECT DATABASE()')).toMatchObject({ rows: [['mysql']] })
    expect(storage.decryptions).toBe(1)
    for (const encoding of ['utf8', 'utf16le'] as const)
      expect(readFileSync(file).includes(Buffer.from(password, encoding))).toBe(false)
  })
})

test.each(['keyring unavailable', 'invalid ciphertext', 'password changed'])(
  '9 unlock recovers from %s',
  async (reason) => {
    await isolated(async (db, dir, storage, reopen) => {
      const control = await admin()
      try {
        const secret = randomBytes(20).toString('hex')
        const user = reason === 'password changed' ? 'rotate' : 'root'
        if (user === 'rotate')
          await control.query("CREATE USER 'rotate'@'%' IDENTIFIED BY ?", [secret])
        const id = await add(
          db,
          { ...options, user, database: '' },
          user === 'rotate' ? secret : password
        )
        db = await reopen()
        if (user === 'rotate')
          await control.query("ALTER USER 'rotate'@'%' IDENTIFIED BY ?", [password])
        else if (reason === 'invalid ciphertext') {
          const raw = new DatabaseSync(join(dir, 'navidog.db'))
          raw.exec("UPDATE mysql_connections SET password=x'ffee'")
          raw.close()
        } else storage.available = false
        await expect(query(db, id, 'SELECT 1')).rejects.toThrow()
        expect(await db.handle({ action: 'connections' })).toMatchObject([
          { id, needsPassword: true }
        ])
        await expect(db.handle({ action: 'unlock', id, password: 'incorrect' })).rejects.toThrow(
          /Access denied/
        )
        await db.handle({ action: 'unlock', id, password })
        expect((await query(db, id, 'SELECT 1')).rows).toEqual([['1']])
        db = await reopen()
        if (!storage.available) {
          expect(await db.handle({ action: 'connections' })).toMatchObject([
            { id, needsPassword: true }
          ])
        } else expect((await query(db, id, 'SELECT 2')).rows).toEqual([['2']])
      } finally {
        control.destroy()
      }
    })
  }
)

test('10 verifies an IP-only SAN on both the session and pool', async () => {
  await isolated(async (db) => {
    const id = await add(db, { ...options, ssl: true })
    expect((await query(db, id, "SHOW STATUS LIKE 'Ssl_cipher'")).rows[0][1]).toBeTruthy()
    expect(await db.handle({ action: 'listDatabases', id })).toContain('mysql')
    await expect(
      db.handle({
        action: 'addMysql',
        name: 'wrong host',
        password,
        options: { ...options, ssl: true, host: 'localhost' }
      })
    ).rejects.toThrow(/certificate|altnames/i)
  })
})

test('15 disabling identity checks still negotiates TLS', async () => {
  await isolated(async (db) => {
    const id = await add(db, { ...options, ssl: true, verifyCertificate: false })
    expect((await query(db, id, "SHOW SESSION STATUS LIKE 'Ssl_cipher'")).rows[0][1]).toBeTruthy()
  })
})

test('5 reads initial NO_BACKSLASH_ESCAPES before splitting the first batch', async () => {
  const control = await admin()
  try {
    await control.query("SET GLOBAL sql_mode='NO_BACKSLASH_ESCAPES'")
    await isolated(async (db) => {
      const id = await add(db)
      expect((await query(db, id, "SELECT 'a\\'; SELECT 2")).rows).toEqual([['2']])
    })
  } finally {
    await control.query('SET GLOBAL sql_mode=@@SESSION.sql_mode')
    control.destroy()
  }
})

test('6 schema changes inside executable comments work without server tracking', async () => {
  await run('USE mysql; SET session_track_schema=OFF')
  try {
    await run('/*!80000 USE sample */; SELECT DATABASE()')
    expect((await history())[0].database).toBe('sample')
    expect(await service.handle({ action: 'currentDatabase', id })).toBe('sample')
  } finally {
    await run('SET session_track_schema=ON')
  }
})

test('8 CALL preserves a result set preceding its OK packet and logs success', async () => {
  await run('CREATE PROCEDURE sample.returns_rows() SELECT 123 AS value_col')
  expect(await run('CALL sample.returns_rows()')).toMatchObject({
    columns: ['value_col'],
    rows: [['123']],
    rowCount: 1
  })
  expect((await history())[0]).toMatchObject({
    sql: 'CALL sample.returns_rows()',
    success: true,
    rowCount: 1
  })
})

test('12 MySQL export terminates a statement after a hash comment containing a semicolon', async () => {
  await run('SELECT 1 # comment ;')
  await run('SELECT 2 # next')
  const script = await service.handle({ action: 'exportHistory', filter: { connection: 'local' } })
  expect(script).toContain('SELECT 1 # comment ;\n;\n')
})

test('13 concurrent query rejection gets a failure entry', async () => {
  const active = run('SELECT SLEEP(0.3)')
  try {
    await delay(40)
    const sql = 'SELECT 13 AS busy'
    await expect(run(sql)).rejects.toThrow(/正在执行/)
    expect((await history())[0]).toMatchObject({
      sql,
      success: false,
      error: expect.stringContaining('正在执行')
    })
  } finally {
    await active
  }
})

test('2 stopping after an OK packet reports every remaining statement', async () => {
  await isolated(async (db) => {
    const id = await add(db)
    const pending = query(db, id, 'SET @done=1; SET @done=2; # ignored ;\n SELECT 3; /* ignored */')
    const rejected = expect(pending).rejects.toThrow('已停止，后续 2 条未执行')
    await Promise.all([db.handle({ action: 'cancel', id }), rejected])
    expect((await query(db, id, 'SELECT @done')).rows).toEqual([['1']])
  })
})

test.each([false, true])(
  '7 failed KILL does not poison results or prevent retry (retry=%s)',
  async (retry) => {
    const control = await admin()
    const user = retry ? 'retry_kill' : 'failed_kill'
    try {
      await control.query("CREATE USER ?@'%' IDENTIFIED BY ? WITH MAX_USER_CONNECTIONS 1", [
        user,
        password
      ])
      await isolated(async (db) => {
        const id = await add(db, { ...options, user, database: '' })
        const sql = 'SELECT SLEEP(0.8)'
        const pending = query(db, id, sql).then(
          (result) => result,
          (error: Error) => error
        )
        await delay(80)
        await expect(db.handle({ action: 'cancel', id })).rejects.toThrow(/max_user_connections/i)
        if (retry) {
          await control.query("ALTER USER ?@'%' WITH MAX_USER_CONNECTIONS 2", [user])
          await db.handle({ action: 'cancel', id })
          expect(await pending).toMatchObject({ message: expect.stringMatching(/interrupt/i) })
        } else expect(await pending).toMatchObject({ rows: [['0']] })
        expect(await db.handle({ action: 'history' })).toMatchObject([{ sql, success: !retry }])
      })
    } finally {
      control.destroy()
    }
  }
)

test('3 open table counts all rows but displays only the first thousand', async () => {
  await run(
    'SET cte_max_recursion_depth=2000; CREATE TABLE sample.many AS WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM t WHERE n<1001) SELECT n FROM t'
  )
  const result = (await service.handle({
    action: 'openTable',
    id,
    database: 'sample',
    table: 'many'
  })) as QueryResult
  expect(result.rows).toHaveLength(1000)
  expect(result.rowCount).toBe(1001)
  expect((await history())[0]).toMatchObject({ rowCount: 1001, source: '打开表' })
})

test('3 streams a large editor response without retaining its 96 MiB tail', async () => {
  const before = process.memoryUsage().heapUsed
  let peak = before
  const sample = (): void => {
    peak = Math.max(peak, process.memoryUsage().heapUsed)
  }
  const timer = setInterval(sample, 5)
  try {
    const result = await run(
      "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM t WHERE n<1000) SELECT 'first' FROM t UNION ALL SELECT REPEAT('x', 98304) FROM t"
    )
    sample()
    expect(result.rowCount).toBe(2000)
    expect(result.rows).toHaveLength(1000)
    expect(result.rows[999]).toEqual(['first'])
    expect(peak - before).toBeLessThan(64 * 1024 * 1024)
  } finally {
    clearInterval(timer)
  }
}, 15000)

test.each([false, true])(
  '1 evicts a killed idle session, preserving schema and warning about lost transaction=%s',
  async (transaction) => {
    await isolated(async (db) => {
      const id = await add(db)
      const control = await admin()
      try {
        const result = await query(db, id, 'USE sample; SELECT CONNECTION_ID()')
        if (transaction) await query(db, id, 'BEGIN; INSERT INTO sample.tx VALUES(72)')
        await control.query('KILL CONNECTION ' + result.rows[0][0])
        await delay(100)
        if (transaction) {
          await db.handle({ action: 'currentDatabase', id })
          const sql = 'INSERT INTO sample.tx VALUES(73)'
          const message = '连接已断开，未提交的事务已丢失'
          await expect(query(db, id, sql)).rejects.toThrow(message)
          const entries = (await db.handle({ action: 'history' })) as HistoryEntry[]
          expect(entries[0]).toMatchObject({
            sql,
            error: message,
            success: false,
            database: 'sample'
          })
        }
        const after = await query(db, id, 'SELECT DATABASE(), CONNECTION_ID()')
        expect(after.rows[0][0]).toBe('sample')
        expect(after.rows[0][1]).not.toBe(result.rows[0][0])
        expect((await query(db, id, 'SELECT * FROM sample.tx')).rows).toEqual([])
      } finally {
        control.destroy()
      }
    })
  }
)

test('1 disconnect during a query fails the lost transaction exactly once and permits reconnect', async () => {
  await isolated(async (db) => {
    const id = await add(db)
    const control = await admin()
    try {
      const thread = (await query(db, id, 'BEGIN; SELECT CONNECTION_ID()')).rows[0][0]
      const sql = 'SELECT SLEEP(4)'
      const failed = expect(query(db, id, sql)).rejects.toThrow('连接已断开，未提交的事务已丢失')
      await delay(80)
      await control.query('KILL CONNECTION ' + thread)
      await failed
      expect(await db.handle({ action: 'history', filter: { success: false } })).toMatchObject([
        { sql, error: '连接已断开，未提交的事务已丢失' }
      ])
      expect((await query(db, id, 'SELECT 1')).rows).toEqual([['1']])
    } finally {
      control.destroy()
    }
  })
})

test('reconnect refused after a password change asks for the password again', async () => {
  await isolated(async (db) => {
    const control = await admin()
    try {
      const secret = randomBytes(20).toString('hex')
      await control.query("CREATE USER 'relogin'@'%' IDENTIFIED BY ?", [secret])
      const id = await add(db, { ...options, user: 'relogin', database: '' }, secret)
      const thread = (await query(db, id, 'SELECT CONNECTION_ID()')).rows[0][0]
      await control.query("ALTER USER 'relogin'@'%' IDENTIFIED BY ?", [password])
      await control.query('KILL CONNECTION ' + thread)
      await delay(100)
      await expect(query(db, id, 'SELECT 1')).rejects.toThrow(/Access denied/)
      const entries = (await db.handle({ action: 'history' })) as HistoryEntry[]
      expect(entries[0]).toMatchObject({ sql: 'SELECT 1', success: false })
      expect(entries[0].error).toMatch(/^重新连接失败：.*Access denied/)
      expect(await db.handle({ action: 'connections' })).toMatchObject([
        { id, needsPassword: true }
      ])
      await db.handle({ action: 'unlock', id, password })
      expect((await query(db, id, 'SELECT 2')).rows).toEqual([['2']])
    } finally {
      await control.query("DROP USER IF EXISTS 'relogin'@'%'")
      control.destroy()
    }
  })
})

test('Stop while reconnecting a dropped session sends no statement', async () => {
  await isolated(async (db) => {
    const id = await add(db)
    const control = await admin()
    try {
      await query(db, id, 'CREATE TABLE IF NOT EXISTS sample.reconnect_stop(v INT)')
      const thread = (await query(db, id, 'SELECT CONNECTION_ID()')).rows[0][0]
      await control.query('KILL CONNECTION ' + thread)
      await delay(100)
      const pending = query(db, id, 'INSERT INTO sample.reconnect_stop VALUES (1)')
      const rejected = expect(pending).rejects.toThrow('已停止，语句未执行')
      await Promise.all([db.handle({ action: 'cancel', id }), rejected])
      expect((await query(db, id, 'SELECT COUNT(*) FROM sample.reconnect_stop')).rows).toEqual([
        ['0']
      ])
    } finally {
      control.destroy()
    }
  })
})

// ---- 新增功能 MySQL 集成测试 ----
test('testMysql returns server version and latency', async () => {
  const res = (await service.handle({
    action: 'testMysql',
    options,
    password
  })) as { version: string; ms: number }
  expect(res.version).toMatch(/^8\.4/)
  expect(res.ms).toBeGreaterThanOrEqual(0)
})

test('supports openConnection, connectionInfo, databaseInfo, updateMysql, disconnect and deleteConnection', async () => {
  await isolated(async (db) => {
    const cid = await add(db)
    const info = (await db.handle({ action: 'connectionInfo', id: cid })) as {
      connected: boolean
      version: string
      sessions: number
    }
    expect(info.connected).toBe(true)
    expect(info.version).toMatch(/^8\.4/)
    expect(info.sessions).toBeGreaterThanOrEqual(1)

    const dbInfo = (await db.handle({
      action: 'databaseInfo',
      id: cid,
      database: 'sample'
    })) as { name: string; charset: string; collation: string }
    expect(dbInfo.name).toBe('sample')
    expect(dbInfo.charset).toBeTruthy()
    expect(dbInfo.collation).toBeTruthy()

    // Close & reopen connection
    await db.handle({ action: 'disconnect', id: cid })
    expect(await db.handle({ action: 'connectionInfo', id: cid })).toEqual({
      connected: false,
      version: '',
      sessions: 0
    })
    const reopenedInfo = (await db.handle({ action: 'openConnection', id: cid })) as {
      connected: boolean
      version: string
    }
    expect(reopenedInfo.connected).toBe(true)
    expect(reopenedInfo.version).toMatch(/^8\.4/)

    const updated = (await db.handle({
      action: 'updateMysql',
      id: cid,
      name: 'renamed-conn',
      options: { ...options, group: '测试组', color: 'red' }
    })) as Connection
    expect(updated.name).toBe('renamed-conn')
    expect(updated.mysql.group).toBe('测试组')
    expect(updated.mysql.color).toBe('red')
    await db.handle({ action: 'deleteConnection', id: cid })
    expect(await db.handle({ action: 'connections' })).toEqual([])
  })
})

test('executes DELIMITER scripts, lists objects, inspects tableDetail and ER model', async () => {
  await run(`
    USE sample;
    CREATE TABLE users (
      id INT PRIMARY KEY AUTO_INCREMENT,
      name VARCHAR(64) NOT NULL,
      city VARCHAR(32)
    ) COMMENT='用户表';
    CREATE TABLE orders (
      id INT PRIMARY KEY AUTO_INCREMENT,
      user_id INT NOT NULL,
      amount DECIMAL(10,2) NOT NULL,
      status VARCHAR(16) DEFAULT 'pending',
      KEY idx_user (user_id),
      CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users(id)
    ) COMMENT='订单表';
    CREATE VIEW paid_orders AS SELECT * FROM orders WHERE status = 'paid';
    DELIMITER $$
    CREATE FUNCTION double_it(x INT) RETURNS INT DETERMINISTIC
    BEGIN
      RETURN x * 2;
    END$$
    DELIMITER ;
  `)

  const views = (await service.handle({
    action: 'listObjects',
    id,
    kind: 'view',
    database: 'sample'
  })) as { name: string }[]
  expect(views.map((v) => v.name)).toContain('paid_orders')

  const funcs = (await service.handle({
    action: 'listObjects',
    id,
    kind: 'function',
    database: 'sample'
  })) as { name: string }[]
  expect(funcs.map((f) => f.name)).toContain('double_it')

  expect((await run('SELECT sample.double_it(21)')).rows).toEqual([[42]])

  const detail = (await service.handle({
    action: 'tableDetail',
    id,
    database: 'sample',
    table: 'orders'
  })) as {
    columns: { name: string; key: string }[]
    foreignKeys: { refTable: string }[]
    ddl: string
  }
  expect(detail.columns.find((c) => c.name === 'id')?.key).toBe('PRI')
  expect(detail.foreignKeys[0]?.refTable).toBe('users')
  expect(detail.ddl).toContain('CREATE TABLE `orders`')

  const er = (await service.handle({
    action: 'erModel',
    id,
    database: 'sample'
  })) as { tables: { name: string }[]; relations: { fromTable: string; toTable: string }[] }
  expect(er.tables.map((t) => t.name)).toContain('orders')
  expect(er.relations).toContainEqual(
    expect.objectContaining({ fromTable: 'orders', toTable: 'users' })
  )

  const summary = (await service.handle({
    action: 'schemaSummary',
    id,
    database: 'sample'
  })) as Record<string, string[]>
  expect(summary.users).toEqual(['id', 'name', 'city'])
})

test('supports paginated tableData, filters, sort, inline CRUD edits and transactions', async () => {
  await service.handle({
    action: 'applyTableChanges',
    id,
    database: 'sample',
    table: 'users',
    changes: {
      inserts: [
        { name: 'Alice', city: '上海' },
        { name: 'Bob', city: '北京' },
        { name: 'Carol', city: '上海' }
      ],
      updates: [],
      deletes: []
    }
  })

  const filtered = (await service.handle({
    action: 'tableData',
    query: {
      id,
      database: 'sample',
      table: 'users',
      page: 1,
      pageSize: 10,
      filters: [{ column: 'city', op: '=', value: '上海' }],
      sort: { column: 'name', dir: 'DESC' }
    }
  })) as { total: number; rows: unknown[][] }
  expect(filtered.total).toBe(2)
  expect(filtered.rows.map((r) => r[1])).toEqual(['Carol', 'Alice'])

  // Update & delete by PK
  const aliceId = filtered.rows[1][0] as number
  await service.handle({
    action: 'applyTableChanges',
    id,
    database: 'sample',
    table: 'users',
    changes: {
      inserts: [],
      updates: [{ keys: { id: aliceId }, changes: { city: '深圳' } }],
      deletes: [{ id: filtered.rows[0][0] as number }]
    }
  })
  expect((await run('SELECT name, city FROM sample.users ORDER BY id')).rows).toEqual([
    ['Alice', '深圳'],
    ['Bob', '北京']
  ])

  // Transaction rollback
  const txBegin = (await service.handle({ action: 'txAction', id, op: 'begin' })) as {
    inTransaction: boolean
  }
  expect(txBegin.inTransaction).toBe(true)
  await service.handle({
    action: 'applyTableChanges',
    id,
    database: 'sample',
    table: 'users',
    changes: { inserts: [{ name: 'Temp', city: '杭州' }], updates: [], deletes: [] }
  })
  const txRollback = (await service.handle({ action: 'txAction', id, op: 'rollback' })) as {
    inTransaction: boolean
  }
  expect(txRollback.inTransaction).toBe(false)
  expect((await run('SELECT COUNT(*) FROM sample.users')).rows).toEqual([['2']])
})

test('supports EXPLAIN, multi-result sets, export (xlsx/csv/json/sql), import, backup and autoJobs', async () => {
  const multi = await run('SELECT 1 AS a; SELECT 2 AS b')
  expect(multi.results).toHaveLength(2)
  expect(multi.results?.[0].rows).toEqual([['1']])
  expect(multi.results?.[1].rows).toEqual([['2']])

  const explained = (await service.handle({
    action: 'explain',
    id,
    sql: 'SELECT * FROM sample.users'
  })) as QueryResult
  expect(explained.columns.length).toBeGreaterThan(3)

  // Export table to xlsx, csv, json, sql
  for (const format of ['xlsx', 'csv', 'json', 'sql'] as const) {
    const filePath = join(directory, `users.${format}`)
    const exp = (await service.handle({
      action: 'exportData',
      request: { mode: 'table', format, filePath, id, database: 'sample', table: 'users' }
    })) as { rows: number; bytes: number }
    expect(exp.rows).toBe(2)
    expect(exp.bytes).toBeGreaterThan(20)
  }

  // Import CSV back into a duplicate table
  await service.handle({
    action: 'execDdl',
    id,
    database: 'sample',
    sql: 'CREATE TABLE sample.users_imp LIKE sample.users'
  })
  const imp = (await service.handle({
    action: 'runImport',
    request: {
      id,
      database: 'sample',
      table: 'users_imp',
      format: 'csv',
      filePath: join(directory, 'users.csv'),
      skipHeader: true,
      columnMap: { name: 'name', city: 'city' }
    }
  })) as { imported: number }
  expect(imp.imported).toBe(2)
  expect((await run('SELECT COUNT(*) FROM sample.users_imp')).rows).toEqual([['2']])

  // Backup and restore
  const bak = (await service.handle({
    action: 'createBackup',
    id,
    database: 'sample',
    name: 'test_snap'
  })) as { id: number; size: number }
  expect(bak.size).toBeGreaterThan(100)
  await run('DELETE FROM sample.users_imp')
  const restored = (await service.handle({
    action: 'restoreBackup',
    backupId: bak.id
  })) as { executed: number }
  expect(restored.executed).toBeGreaterThan(0)
  expect((await run('SELECT COUNT(*) FROM sample.users_imp')).rows).toEqual([['2']])

  // AutoJob execution
  const job = (await service.handle({
    action: 'saveAutoJob',
    job: {
      name: '统计任务',
      connectionId: id,
      database: 'sample',
      kind: 'query',
      sql: 'SELECT COUNT(*) FROM users',
      intervalMinutes: 60,
      enabled: true
    }
  })) as { id: number }
  const ran = (await service.handle({ action: 'runAutoJob', id: job.id })) as {
    lastStatus: string
  }
  expect(ran.lastStatus).toBe('ok')
})

test('signals reconnected=true after automatic reconnect of an idle killed session', async () => {
  await isolated(async (db) => {
    const cid = await add(db)
    const control = await admin()
    try {
      const tid = (await query(db, cid, 'SELECT CONNECTION_ID()')).rows[0][0]
      await control.query('KILL CONNECTION ' + tid)
      await delay(100)
      const after = await query(db, cid, 'SELECT 1')
      expect(after.reconnected).toBe(true)
    } finally {
      control.destroy()
    }
  })
})
