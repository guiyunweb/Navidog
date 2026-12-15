import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixturePath } from './db/app-data'
import type { BrowserWindow } from 'electron'
import type { Connection, HistoryEntry, QueryResult } from '../shared/api'

export async function runSelftest(win: BrowserWindow, directory: string): Promise<object> {
  const evaluate = <T>(script: string): Promise<T> => win.webContents.executeJavaScript(script)
  const path = fixturePath(directory)
  const connection = await evaluate<Connection>(
    `window.navidog.addConnection('自检', ${JSON.stringify(path)})`
  )
  assert.equal(connection.path, path)
  const good = 'SELECT count(*) AS total FROM sample;'
  const bad = 'SELECT *\nFROM missing_table;'
  const execute = (sql: string): Promise<QueryResult> =>
    evaluate(`window.navidog.query(${connection.id}, ${JSON.stringify(sql)})`)
  const result = await execute(good)
  assert.deepEqual(result.rows, [[0]])
  await assert.rejects(execute(bad), /no such table: missing_table/)
  const rows = await evaluate<HistoryEntry[]>('window.navidog.history()')
  const success = rows.find((row) => row.sql === good)
  const failure = rows.find((row) => row.sql === bad)
  assert.ok(success, '历史缺少成功 SQL')
  assert.ok(failure, '历史缺少失败 SQL')
  assert.equal(success.success, true)
  assert.equal(failure.success, false)
  assert.equal(failure.error, 'no such table: missing_table')
  assert.equal(success.rowCount, 1)
  assert.equal(success.connection, '自检')
  assert.equal(failure.source, '查询编辑器')
  assert.ok(
    rows.some(
      (row) => row.source === '对象浏览' && row.sql.includes('sqlite_schema') && row.success
    )
  )
  const file = await evaluate<string>('window.navidog.exportHistory()')
  assert.equal(file, join(directory, 'history.sql'))
  const output = await readFile(file, 'utf8')
  // The successful statement must be exported as a runnable line, not commented out.
  assert.ok(output.split('\n').includes(good), '成功 SQL 未以可执行形式导出')
  assert.ok(
    output.includes(
      `-- ${failure.time} | 自检 | main | 查询编辑器 | ${failure.ms} ms\n-- SELECT *\n-- FROM missing_table;`
    )
  )
  assert.ok(
    !output.split('\n').some((line) => line.includes('missing_table') && !line.startsWith('-- '))
  )

  // Reload the renderer so its connection tree is rebuilt from the saved database.
  await win.loadFile(join(__dirname, '../renderer/index.html'))
  const dom = await evaluate<{
    toolbar: boolean
    tabs: string[]
    editor: boolean
    table: string
    isolated: boolean
    failedRows: number
    previewColumn: string
    dialog: boolean
    mysqlForm: boolean
    sessionOnly: boolean
  }>(`
    (async()=>{
      for(let count=0;count<100&&!document.querySelector('.node.child');count++)await new Promise(r=>setTimeout(r,30))
      const waitFor=async selector=>{
        for(let i=0;i<100;i++){
          const el=document.querySelector(selector)
          if(el)return el
          await new Promise(r=>setTimeout(r,25))
        }
        throw new Error('DOM 未出现 '+selector)
      }
      const click=async selector=>(await waitFor(selector)).click()
      await click('.node.child')
      const previewColumn=(await waitFor('.pane.active:has(.botbar) table th:nth-child(2)')).textContent
      await click('[role="tab"]:nth-child(2)')
      await waitFor('.pane.active .cm-editor')
      await click('[role="tab"]:nth-child(3)')
      await click('.history .seg button:last-child')
      await waitFor('.history tbody tr.err:only-child')
      const failedRows=document.querySelectorAll('.history tbody tr').length
      await click('.toolbar .tb-btn')
      const dialog=!!(await waitFor('dialog[open] input#path'))
      const engine = await waitFor('dialog[open] #engine')
      engine.value = 'MySQL'
      engine.dispatchEvent(new Event('change', {bubbles:true}))
      const port = await waitFor('dialog[open] #port')
      const mysqlForm = port.value === '3306' && ['host','user','password','database','ssl'].every(
        id => document.querySelector('dialog[open] #' + id)
      ) && !!document.querySelector('input[name="verify"]') && !document.querySelector('#path')
      const sessionOnly = document.querySelector('dialog').textContent.includes('仅本次有效')
      return {
        mysqlForm,sessionOnly,dialog,failedRows,previewColumn,
        toolbar:!!document.querySelector('[role="toolbar"]'),
        tabs:[...document.querySelectorAll('[role="tab"]')].map(t=>t.textContent.trim()),
        editor:!!document.querySelector('.cm-editor'),
        table:document.querySelector('.node.child')?.textContent,
        isolated:typeof window.require==='undefined'&&typeof window.process==='undefined'
      }
    })()
  `)
  assert.equal(dom.toolbar, true)
  assert.deepEqual(dom.tabs, ['对象', '查询', '历史日志'])
  assert.equal(dom.editor, true)
  assert.equal(dom.table, 'sample')
  assert.equal(dom.isolated, true)
  assert.equal(dom.failedRows, 1)
  assert.equal(dom.previewColumn, 'id')
  assert.equal(dom.dialog, true)
  assert.equal(dom.mysqlForm, true)
  assert.equal(dom.sessionOnly, !(await evaluate<boolean>('window.navidog.canSavePassword()')))
  // Opening a table from the tree must itself be logged.
  const after = await evaluate<HistoryEntry[]>('window.navidog.history()')
  assert.ok(
    after.some((row) => row.source === '打开表' && row.sql.includes('"sample"') && row.success),
    '打开表的查询未记入历史'
  )
  const mysqlPort = process.env.NAVIDOG_MYSQL_PORT
  const mysqlPassword = process.env.NAVIDOG_MYSQL_PASSWORD
  const mysql =
    mysqlPort && mysqlPassword
      ? await testMysqlWindow(win, directory, mysqlPort, mysqlPassword)
      : undefined
  // Electron's SQLite refuses the ATTACH before opening, so no file appears.
  const attached = join(directory, 'attached.db')
  await assert.rejects(execute(`ATTACH '${attached}' AS private`), /应用数据/)
  assert.equal(existsSync(attached), false, 'ATTACH 在应用数据目录创建了文件')
  return {
    mysql,
    ok: true,
    attachRefused: true,
    success: success.success,
    failure: failure.success,
    metadata: true,
    failedSqlCommented: true,
    ...dom
  }
}

// Only the Docker suite supplies credentials. Exercise the real form, utility process and stop button.
async function testMysqlWindow(
  win: BrowserWindow,
  directory: string,
  port: string,
  password: string
): Promise<{ stopMs: number; passwordAbsent: boolean; sslCipher: string }> {
  const evaluate = <T>(script: string): Promise<T> => win.webContents.executeJavaScript(script)
  await evaluate(`
    (async () => {
      const input = (id, value) => {
        const el = document.getElementById(id)
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      input('name', 'MySQL 自检')
      input('port', ${JSON.stringify(port)})
      input('user', 'root')
      input('database', 'mysql')
      input('password', ${JSON.stringify(password)})
      document.querySelector('input[name=verify]').click()
      await new Promise(resolve => setTimeout(resolve, 50))
      document.querySelector('dialog .blue').click()
    })()
  `)
  await evaluate(`
    (async () => {
      const waitFor = async selector => {
        for (let i=0; i<200; i++) {
          const el = document.querySelector(selector)
          if (el) return el
          const error = document.querySelector('dialog [role=alert], .error-bar')
          if (error) throw new Error(error.textContent)
          await new Promise(resolve => setTimeout(resolve, 25))
        }
        throw new Error('DOM 未出现 ' + selector)
      }
      await waitFor('body:not(:has(dialog)) .node.database.open + .node.child')
      document.querySelector('[role=tab]:nth-child(2)').click()
      const selector = await waitFor('.pane.active select[aria-label=当前库]')
      if (selector.value !== 'mysql') throw new Error('默认库错误')
      selector.value = 'information_schema'
      selector.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor('.pane.active pre.message')
      const connection = (await window.navidog.connections()).find(c => c.name === 'MySQL 自检')
      if (await window.navidog.currentDatabase(connection.id) !== 'information_schema') throw new Error('切换库失败')
      document.querySelector('.pane.active .cm-content').focus()
    })()
  `)
  await win.webContents.insertText('SELECT SLEEP(30)')
  const stopMs = await evaluate<number>(`
    (async () => {
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
      await wait(100)
      document.querySelector('.pane.active .primary').click()
      await wait(300)
      const stop = document.querySelector('.pane.active button.st-err')
      if (!stop || stop.disabled || stop.textContent !== '停止') throw new Error('停止按钮不可用')
      const start = performance.now()
      stop.click()
      while (!document.querySelector('.pane.active pre.st-err') && performance.now() - start < 3000) await wait(20)
      return performance.now() - start
    })()
  `)
  assert.ok(stopMs < 3000, '停止查询超时')
  const failures = await evaluate<HistoryEntry[]>(
    "window.navidog.history({connection:'MySQL 自检',success:false})"
  )
  assert.equal(failures.length, 1)
  assert.equal(failures[0].sql, 'SELECT SLEEP(30)')
  assert.equal(failures[0].database, 'information_schema')
  assert.match(failures[0].error ?? '', /interrupt/i)
  const status = await evaluate<QueryResult>(`
    (async () => {
      const connection = (await window.navidog.connections()).find(c => c.name === 'MySQL 自检')
      return window.navidog.query(connection.id, "SHOW SESSION STATUS LIKE 'Ssl_cipher'")
    })()
  `)
  const sslCipher = String(status.rows[0]?.[1] ?? '')
  const bytes = await readFile(join(directory, 'navidog.db'))
  assert.equal(bytes.includes(password), false)
  return { stopMs, passwordAbsent: true, sslCipher }
}
