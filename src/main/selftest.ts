import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { Connection, HistoryEntry, QueryResult } from '../shared/api'

export async function runSelftest(win: BrowserWindow, directory: string): Promise<void> {
  const evaluate = <T>(script: string): Promise<T> => win.webContents.executeJavaScript(script)
  const path = join(directory, 'fixture.db')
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
      return {
        dialog,failedRows,previewColumn,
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
  // Opening a table from the tree must itself be logged.
  const after = await evaluate<HistoryEntry[]>('window.navidog.history()')
  assert.ok(
    after.some((row) => row.source === '打开表' && row.sql.includes('"sample"') && row.success),
    '打开表的查询未记入历史'
  )
  console.log(
    JSON.stringify({
      ok: true,
      success: success.success,
      failure: failure.success,
      metadata: true,
      failedSqlCommented: true,
      ...dom
    })
  )
}
