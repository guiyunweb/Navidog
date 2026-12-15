import { afterEach, beforeEach, expect, test } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { exportSql, Store } from '../src/main/db/store'
import {
  buildCsv,
  buildJson,
  loadImportRows,
  parseCsv,
  previewImportFile
} from '../src/main/db/transfer'
import { buildXlsx } from '../src/main/db/xlsx'

let directory: string
let store: Store

beforeEach(() => {
  directory = mkdtempSync(join(process.cwd(), 'node_modules', 'navidog-test-'))
  store = new Store(directory)
})

afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

test('filters history by category, status, connection, search and date range', () => {
  store.record({
    time: '2099-01-01 10:00:00',
    connection: 'prod',
    database: 'shop',
    source: '查询编辑器',
    sql: 'SELECT * FROM orders',
    ms: 12,
    rowCount: 10,
    success: true,
    error: null
  })
  store.record({
    time: '2099-01-01 10:01:00',
    connection: 'prod',
    database: 'shop',
    source: '数据编辑',
    sql: "UPDATE orders SET status = 'paid' WHERE id = 1",
    ms: 4,
    rowCount: 1,
    success: true,
    error: null
  })
  store.record({
    time: '2099-01-01 10:02:00',
    connection: 'dev',
    database: 'shop',
    source: '结构变更',
    sql: 'ALTER TABLE orders ADD COLUMN note VARCHAR(64)',
    ms: 30,
    rowCount: 0,
    success: true,
    error: null
  })
  store.record({
    time: '2099-01-01 10:03:00',
    connection: 'prod',
    database: 'shop',
    source: '查询编辑器',
    sql: 'SELECT * FROM missing_tbl',
    ms: 2,
    rowCount: 0,
    success: false,
    error: "Table 'shop.missing_tbl' doesn't exist"
  })

  expect(store.history({ category: 'read' })).toHaveLength(1)
  expect(store.history({ category: 'write' })).toHaveLength(1)
  expect(store.history({ category: 'ddl' })).toHaveLength(1)
  expect(store.history({ category: 'error' })).toHaveLength(1)
  expect(store.history({ connection: 'dev' })).toHaveLength(1)
  expect(store.history({ search: 'missing_tbl' })).toHaveLength(1)
})

test('exportSql respects NO_BACKSLASH_ESCAPES and comments failed statements', () => {
  store.record({
    time: '2026-12-15 10:00:00',
    connection: 'local',
    database: 'shop',
    source: '查询编辑器',
    sql: "SELECT '\\'",
    ms: 1,
    rowCount: 1,
    success: true,
    error: null,
    noBackslash: true
  })
  store.record({
    time: '2026-12-15 10:01:00',
    connection: 'local',
    database: 'shop',
    source: '查询编辑器',
    sql: 'SELECT *\nFROM bad_table',
    ms: 1,
    rowCount: 0,
    success: false,
    error: 'missing'
  })
  const out = exportSql(store.history())
  expect(out).toContain("SELECT '\\'\n;\n")
  expect(out).not.toContain('*/')
  expect(out).toContain('-- SELECT *\n-- FROM bad_table')
})

test('persists saved queries, backups and auto jobs', () => {
  const saved = store.saveQuery({
    name: '订单统计',
    connectionId: 1,
    database: 'shop',
    sql: 'SELECT COUNT(*) FROM orders'
  })
  expect(store.savedQueries()).toHaveLength(1)
  const updated = store.saveQuery({ ...saved, name: '订单汇总' })
  expect(updated.name).toBe('订单汇总')
  store.deleteSavedQuery(saved.id)
  expect(store.savedQueries()).toHaveLength(0)

  const backup = store.addBackup({
    name: 'shop_bak',
    connectionId: 1,
    connectionName: 'local',
    database: 'shop',
    filePath: join(directory, 'shop_bak.sql'),
    size: 1024,
    createdAt: '2026-12-15 12:00:00'
  })
  expect(store.backups(1)).toHaveLength(1)
  store.deleteBackup(backup.id)
  expect(store.backups(1)).toHaveLength(0)

  const job = store.saveAutoJob({
    name: '每小时检查',
    connectionId: 1,
    database: 'shop',
    kind: 'query',
    sql: 'SELECT 1',
    intervalMinutes: 60,
    enabled: true
  })
  expect(store.autoJobs()).toHaveLength(1)
  const ran = store.updateAutoJobStatus(job.id, 'ok', '执行成功')
  expect(ran.lastStatus).toBe('ok')
  store.deleteAutoJob(job.id)
  expect(store.autoJobs()).toHaveLength(0)
})

test('generates valid XLSX, CSV and JSON buffers and parses CSV/JSON imports', async () => {
  const xlsx = buildXlsx(
    'orders',
    ['id', 'city', 'amount'],
    [
      [1, '上海', 99.5],
      [2, null, 10]
    ]
  )
  // ZIP magic signature PK\x03\x04
  expect(xlsx.subarray(0, 4).toString('hex')).toBe('504b0304')
  expect(xlsx.length).toBeGreaterThan(200)

  const csvBuf = buildCsv(
    ['id', 'name'],
    [
      [1, 'a, "b"\nc'],
      [2, null]
    ],
    { bom: true }
  )
  const parsed = parseCsv(csvBuf.toString('utf8'))
  expect(parsed).toEqual([
    ['id', 'name'],
    ['1', 'a, "b"\nc'],
    ['2', '']
  ])

  const csvFile = join(directory, 'in.csv')
  writeFileSync(csvFile, csvBuf)
  const pv = await previewImportFile(csvFile, 'csv')
  expect(pv.headers).toEqual(['id', 'name'])
  expect(pv.totalRows).toBe(2)

  const loadedCsv = await loadImportRows(csvFile, 'csv', {
    skipHeader: true,
    columnMap: { id: 'user_id', name: 'full_name' }
  })
  expect(loadedCsv.columns).toEqual(['user_id', 'full_name'])
  expect(loadedCsv.rows).toEqual([
    ['1', 'a, "b"\nc'],
    ['2', null]
  ])

  const jsonBuf = buildJson(['id', 'city'], [[1, '北京']])
  const jsonFile = join(directory, 'in.json')
  writeFileSync(jsonFile, jsonBuf)
  const loadedJson = await loadImportRows(jsonFile, 'json', {})
  expect(loadedJson).toEqual({ columns: ['id', 'city'], rows: [[1, '北京']] })
})
