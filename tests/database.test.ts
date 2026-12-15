import { afterEach, beforeEach, expect, test } from 'vitest'
import { mkdirSync, symlinkSync, linkSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseService } from '../src/main/db/service'
import type { Connection, HistoryEntry, HistoryFilter, QueryResult } from '../src/shared/api'

let directory: string
let service: DatabaseService
let connection: Connection

beforeEach(async () => {
  directory = mkdtempSync(join(process.cwd(), 'node_modules', 'navidog-test-'))
  mkdirSync(join(directory, 'app'), { recursive: true })
  service = new DatabaseService(join(directory, 'app'))
  connection = (await service.handle({
    action: 'addConnection',
    name: '本地',
    path: join(directory, 'test.db')
  })) as Connection
})

afterEach(async () => {
  await service.close()
  rmSync(directory, { recursive: true, force: true })
})

async function run(sql: string): Promise<QueryResult> {
  return (await service.handle({ action: 'query', id: connection.id, sql })) as QueryResult
}
async function history(filter?: HistoryFilter): Promise<HistoryEntry[]> {
  return (await service.handle({ action: 'history', filter })) as HistoryEntry[]
}

test('persists connections, tables and history after reopening', async () => {
  await run('CREATE TABLE t(a)')
  await service.close()
  mkdirSync(join(directory, 'app'), { recursive: true })
  service = new DatabaseService(join(directory, 'app'))
  expect(await service.handle({ action: 'connections' })).toEqual([connection])
  expect((await history())[0].sql).toBe('CREATE TABLE t(a)')
  expect(await service.handle({ action: 'listTables', id: connection.id })).toEqual([
    { name: 't', ddl: 'CREATE TABLE t(a)' }
  ])
})

test('records successful queries with original text, timing and count', async () => {
  const sql = 'SELECT 1 AS a UNION ALL SELECT 2'
  const result = await run(sql)
  expect(result.rows).toEqual([[1], [2]])
  expect(result.ms).toBeGreaterThanOrEqual(0)
  expect((await history())[0]).toMatchObject({
    sql,
    time: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/),
    ms: result.ms,
    rowCount: 2,
    success: true,
    connection: '本地',
    database: 'main',
    source: '查询编辑器',
    error: null
  })
})

test('stores the original SQLite error before rethrowing', async () => {
  const sql = 'SELECT * FROM absent'
  await expect(run(sql)).rejects.toThrow('no such table: absent')
  expect((await history())[0]).toMatchObject({
    sql,
    success: false,
    rowCount: 0,
    error: 'no such table: absent'
  })
})

test('logs database and table metadata', async () => {
  expect(await service.handle({ action: 'listDatabases', id: connection.id })).toEqual(['main'])
  expect((await history())[0]).toMatchObject({
    sql: 'PRAGMA database_list',
    source: '对象浏览',
    success: true
  })
  expect((await history())[1].sql).toContain('main.sqlite_schema')
})

test('quotes identifiers and labels open-table reads', async () => {
  await run('CREATE TABLE "a""b"(id); INSERT INTO "a""b" VALUES(9)')
  expect(
    await service.handle({ action: 'openTable', id: connection.id, table: 'a"b' })
  ).toMatchObject({
    rows: [[9]]
  })
  expect((await history())[0]).toMatchObject({ source: '打开表', rowCount: 1 })
})

test('logs each statement including triggers without splitting literals', async () => {
  await run(`CREATE TABLE t(x); CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET x=';'; END;
       INSERT INTO t VALUES(1); SELECT * FROM t; -- end`)
  expect(
    (await history()).filter((row) => row.source === '查询编辑器').map((row) => row.rowCount)
  ).toEqual([1, 1, 0, 0])
  expect((await history())[2].sql).toContain("x=';'; END;")
})

test('handles duplicate columns, NULL, blobs and int64 exactly', async () => {
  expect(await run("SELECT NULL AS x, x'01ff' AS x, 9223372036854775807 AS z")).toMatchObject({
    columns: ['x', 'x', 'z'],
    rows: [[null, "X'01ff'", '9223372036854775807']]
  })
})

test('keeps 1000 display rows and counts the full result', async () => {
  const result = await run(
    'WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1005) SELECT * FROM n'
  )
  expect(result.rows).toHaveLength(1000)
  expect(result.rowCount).toBe(1005)
  expect((await history())[0].rowCount).toBe(1005)
})

test('filters by status, literal text and connection', async () => {
  await run("SELECT 'Abc%'")
  await expect(run('SELECT abc')).rejects.toThrow()
  expect(await history({ success: false, search: 'ABC' })).toHaveLength(1)
  expect(await history({ success: true, search: '%' })).toHaveLength(1)
  expect(await history({ connection: '其他' })).toEqual([])
})

test('exports in execution order with all failed lines commented', async () => {
  await run('SELECT 12;')
  await expect(run('SELECT missing\r\nFROM x\nWHERE 1;')).rejects.toThrow()
  const output = (await service.handle({ action: 'exportHistory' })) as string
  expect(output).toContain('SELECT 12;\n')
  expect(output).toContain('-- SELECT missing\n-- FROM x\n-- WHERE 1;')
  expect(output.indexOf('SELECT 12')).toBeLessThan(output.indexOf('SELECT missing'))
  expect(output).toContain(
    `-- ${(await history())[0].time} | 本地 | main | 查询编辑器 | ${(await history())[0].ms} ms`
  )
})

test('stops at a prepare error and excludes unexecuted statements from history', async () => {
  const failed = "SELECT 'not;the end' FROM absent /* ; */;"
  await expect(run(`SELECT 1; ${failed} SELECT 2;`)).rejects.toThrow('no such table: absent')
  expect(
    (await history())
      .filter((row) => row.source === '查询编辑器')
      .map((row) => [row.sql, row.success])
  ).toEqual([
    [failed, false],
    ['SELECT 1;', true]
  ])
})

test('logs errors raised during execution, not just during prepare', async () => {
  await run('CREATE TABLE t(id INTEGER PRIMARY KEY); INSERT INTO t VALUES(1);')
  await expect(run('INSERT INTO t VALUES(1);')).rejects.toThrow('UNIQUE constraint failed: t.id')
  expect((await history())[0]).toMatchObject({
    success: false,
    error: 'UNIQUE constraint failed: t.id',
    rowCount: 0
  })
})

// ---- 交叉审查后补充 ----
import { DatabaseSync } from 'node:sqlite'
import { renameSync } from 'node:fs'

function replay(script: string): unknown[] {
  // Execute the exported script in a fresh database: it must run and keep statement boundaries.
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE r(v)')
  db.exec(script)
  const rows = db
    .prepare('SELECT v FROM r ORDER BY rowid')
    .all()
    .map((r) => r.v)
  db.close()
  return rows
}

test('exported script stays executable after trailing comments and unclosed block comments', async () => {
  await run('CREATE TABLE r(v)')
  await run('INSERT INTO r VALUES (1) -- trailing ;')
  await run('INSERT INTO r VALUES (2); /* left open')
  await expect(run('SELECT * FROM absent */ ; INSERT INTO r VALUES (99);')).rejects.toThrow()
  await run("INSERT INTO r VALUES ('3;')")
  const output = (await service.handle({ action: 'exportHistory' })) as string
  const script = output.replace(/^CREATE TABLE r\(v\)\n;?$/m, '')
  expect(replay(script.replace('CREATE TABLE r(v)', 'SELECT 0'))).toEqual([1, 2, '3;'])
})

test('a failure after an empty statement records the real failing statement', async () => {
  await expect(run('SELECT 1;; SELECT * FROM absent;')).rejects.toThrow('no such table: absent')
  expect((await history())[0]).toMatchObject({ sql: 'SELECT * FROM absent;', success: false })
})

test('failed trigger history keeps CASE … END and commented headers intact', async () => {
  await run('CREATE TABLE t(a)')
  const trig =
    'CREATE /* c */ TRIGGER tr AFTER INSERT ON t BEGIN SELECT CASE WHEN 1 THEN 1 END; SELECT * FROM t WHERE; END;'
  await expect(run(trig + ' SELECT 2;')).rejects.toThrow()
  expect((await history())[0]).toMatchObject({ sql: trig, success: false })
})

test('a saved connection whose file disappeared fails, logs the SQL and creates nothing', async () => {
  const path = join(directory, 'test.db')
  await service.close()
  renameSync(path, path + '.moved')
  mkdirSync(join(directory, 'app'), { recursive: true })
  service = new DatabaseService(join(directory, 'app'))
  await expect(run('SELECT 1')).rejects.toThrow('数据库文件不存在')
  expect(existsSync(path)).toBe(false)
  expect((await history())[0]).toMatchObject({
    sql: 'SELECT 1',
    success: false,
    connection: '本地'
  })
})

test('refuses direct, symlinked and hard-linked access to application data', async () => {
  const app = join(directory, 'app')
  symlinkSync(app, join(directory, 'alias'))
  linkSync(join(app, 'navidog.db'), join(directory, 'hard.db'))
  for (const path of [
    join(app, 'navidog.db'),
    join(directory, 'alias', 'new.db'),
    join(directory, 'hard.db'),
    join(app, '..cache', 'x.db')
  ]) {
    await expect(
      service.handle({ action: 'addConnection', name: 'private', path })
    ).rejects.toThrow(/应用数据/)
  }
  expect(existsSync(join(app, 'new.db'))).toBe(false)
})

test('refuses ATTACH into the data directory even with aliases and expressions', async () => {
  const path = join(directory, 'app', 'navidog.db')
  symlinkSync(path, join(directory, 'alias.db'))
  for (const target of [
    "'" + path + "'",
    "'" + join(directory, 'alias.db') + "'",
    "'file:" + path + "?mode=rw'",
    "'" + join(directory, 'app') + "/' || 'navidog.db'"
  ]) {
    await expect(
      run('SELECT 1; /* allowed? */ ATTACH DATABASE ' + target + ' AS private')
    ).rejects.toThrow(/应用数据/)
    expect((await history())[0].success).toBe(false)
  }
  await run("ATTACH '" + join(directory, 'allowed.db') + "' AS aux; CREATE TABLE aux.t(x)")
  expect((await run('SELECT * FROM aux.t')).rows).toEqual([])
})

test('rechecks a saved SQLite path when it is replaced with a symlink', async () => {
  await service.close()
  renameSync(connection.path, connection.path + '.moved')
  symlinkSync(join(directory, 'app', 'navidog.db'), connection.path)
  service = new DatabaseService(join(directory, 'app'))
  await expect(run('SELECT * FROM mysql_connections')).rejects.toThrow(/应用数据/)
})
