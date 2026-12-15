import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { HistoryEntry, QueryResult } from '../shared/api'

export async function runSelftest(win: BrowserWindow, directory: string): Promise<object> {
  const evaluate = <T>(script: string): Promise<T> => win.webContents.executeJavaScript(script)

  const dom = await evaluate<{
    toolbar: boolean
    tabs: string[]
    editor: boolean
    isolated: boolean
    mysqlForm: boolean
    sshTab: boolean
    sessionOnly: boolean
  }>(`
    (async()=>{
      const waitFor=async selector=>{
        for(let i=0;i<100;i++){
          const el=document.querySelector(selector)
          if(el)return el
          await new Promise(r=>setTimeout(r,25))
        }
        throw new Error('DOM 未出现 '+selector)
      }
      const click=async selector=>(await waitFor(selector)).click()
      await click('[role="tab"]:nth-child(2)')
      await waitFor('.pane.active .cm-editor')
      await click('[role="tab"]:nth-child(3)')
      await waitFor('.history')
      await click('.toolbar .tb-btn')
      const port = await waitFor('dialog[open] #port')
      const mysqlForm = port.value === '3306' && ['name','host','user','password','database'].every(
        id => document.querySelector('dialog[open] #' + id)
      )
      // Switch to SSH tab in dialog to verify SSH fields exist
      const sheetTabs = [...document.querySelectorAll('dialog[open] .sheet-tabs button')]
      sheetTabs[3]?.click()
      const sshTab = !!(await waitFor('dialog[open] #sshEnabled'))
      // Return to general tab
      sheetTabs[0]?.click()
      await waitFor('dialog[open] #host')
      const sessionOnly = document.querySelector('dialog').textContent.includes('仅本次有效')
      return {
        mysqlForm,sshTab,sessionOnly,
        toolbar:!!document.querySelector('[role="toolbar"]'),
        tabs:[...document.querySelectorAll('[role="tab"]')].map(t=>t.textContent.trim()),
        editor:!!document.querySelector('.cm-editor'),
        isolated:typeof window.require==='undefined'&&typeof window.process==='undefined'
      }
    })()
  `)
  assert.equal(dom.toolbar, true)
  assert.deepEqual(dom.tabs, ['对象', '查询', '历史日志'])
  assert.equal(dom.editor, true)
  assert.equal(dom.isolated, true)
  assert.equal(dom.mysqlForm, true)
  assert.equal(dom.sshTab, true)
  assert.equal(dom.sessionOnly, !(await evaluate<boolean>('window.navidog.canSavePassword()')))

  const mysqlPort = process.env.NAVIDOG_MYSQL_PORT
  const mysqlPassword = process.env.NAVIDOG_MYSQL_PASSWORD
  const mysql =
    mysqlPort && mysqlPassword
      ? await testMysqlWindow(win, directory, mysqlPort, mysqlPassword)
      : undefined

  return {
    mysql,
    ok: true,
    ...dom
  }
}

async function testMysqlWindow(
  win: BrowserWindow,
  directory: string,
  port: string,
  password: string
): Promise<{
  stopMs: number
  passwordAbsent: boolean
  sslCipher: string
  exportedHistory: boolean
}> {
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
      // Disable certificate verification in SSL tab
      const sheetTabs = [...document.querySelectorAll('dialog[open] .sheet-tabs button')]
      sheetTabs[2].click()
      await new Promise(resolve => setTimeout(resolve, 40))
      document.querySelector('dialog[open] input[name=verify]').click()
      await new Promise(resolve => setTimeout(resolve, 40))
      document.querySelector('dialog[open] .blue').click()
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
      if (!stop || stop.disabled || !stop.textContent.includes('停止')) throw new Error('停止按钮不可用')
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
  const exported = await evaluate<string>("window.navidog.exportHistory({}, 'sql')")
  assert.equal(exported, join(directory, 'history.sql'))
  const sqlOut = await readFile(exported, 'utf8')
  assert.ok(sqlOut.includes('-- SELECT SLEEP(30)'))
  const bytes = await readFile(join(directory, 'navidog.db'))
  assert.equal(bytes.includes(password), false)
  return { stopMs, passwordAbsent: true, sslCipher, exportedHistory: true }
}
