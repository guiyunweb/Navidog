import { useEffect, useRef, useState } from 'react'
import { basicSetup, EditorView } from 'codemirror'
import { keymap, placeholder } from '@codemirror/view'
import { Compartment, Prec } from '@codemirror/state'
import { sql, SQLite, MySQL } from '@codemirror/lang-sql'
import type { Connection, QueryResult } from '../../../shared/api'
import { Icon, Results } from './Common'

interface Props {
  active: boolean
  connection?: Connection
  connections: Connection[]
  databases: string[]
  currentDb?: string
  switchTo: (connection: Connection) => void
  completed: (id: number, sql: string) => void
}

export default function Query({
  active,
  connection,
  connections,
  databases,
  currentDb,
  switchTo,
  completed
}: Props): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const runRef = useRef<() => void>(() => {})
  const [dialect] = useState(() => new Compartment())
  const [running, setRunning] = useState<Connection>()
  const mysql = !!connection?.mysql
  const ready = currentDb !== undefined
  const [last, setLast] = useState<{ id: number; message: string; result?: QueryResult }>()
  const [info, setInfo] = useState(true)
  const current = last?.id === connection?.id ? last : undefined
  const shortcut = window.navidog.isMac ? '⌘ Enter' : 'Ctrl + Enter'

  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      extensions: [
        // Must win over basicSetup's Mod-Enter (insertBlankLine), which would clear the
        // selection before we read it and run the whole document instead.
        Prec.highest(
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                runRef.current()
                return true
              }
            }
          ])
        ),
        basicSetup,
        dialect.of(sql({ dialect: SQLite })),
        placeholder('输入 SQL，或选中一段语句运行…')
      ]
    })
    editor.current = view
    return () => view.destroy()
  }, [dialect])
  useEffect(() => {
    editor.current?.dispatch({
      effects: dialect.reconfigure(sql({ dialect: mysql ? MySQL : SQLite }))
    })
  }, [dialect, mysql])
  useEffect(() => {
    if (active) {
      editor.current?.requestMeasure()
      editor.current?.focus()
    }
  }, [active])

  async function run(): Promise<void> {
    if (!connection || !editor.current || running) return
    const { doc, selection } = editor.current.state
    const { from, to } = selection.main
    const text = from === to ? doc.toString() : doc.sliceString(from, to)
    await execute(text)
  }

  async function stop(): Promise<void> {
    if (!running?.mysql) return
    try {
      await window.navidog.cancel(running.id)
    } catch (e) {
      setLast({ id: running.id, message: String(e) })
      setInfo(true)
    }
  }

  async function execute(text: string): Promise<void> {
    if (!connection || !ready || running) return
    const id = connection.id
    setRunning(connection)
    try {
      const result = await window.navidog.query(id, text)
      setLast({
        id,
        result,
        message: `执行成功 · ${result.rowCount} 行 · ${result.ms} ms\n\n${text}`
      })
      setInfo(!result.columns.length)
    } catch (e) {
      setLast({ id, message: String(e) })
      setInfo(true)
    } finally {
      setRunning(undefined)
      if (text.trim()) completed(id, text)
    }
  }

  // Keep the editor keymap pointed at the latest run() (it closes over current state).
  useEffect(() => {
    runRef.current = () => void run()
  })

  return (
    <div
      className={'pane' + (active ? ' active' : '')}
      onKeyDown={(e) => {
        // Already handled by the editor keymap (it calls preventDefault).
        if (e.defaultPrevented) return
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          void run()
        }
      }}
    >
      <div className="subbar">
        <button
          className="sb-btn primary"
          disabled={!connection || !ready || !!running}
          onClick={run}
          title={shortcut}
        >
          <Icon name="play" />
          {running ? '执行中…' : '运行'}
        </button>
        {(running ?? connection)?.mysql && (
          <button
            className="sb-btn st-err"
            disabled={!running}
            onClick={stop}
            title={running ? '停止 · ' + running.name : '停止当前查询'}
          >
            停止
          </button>
        )}
        <div className="tb-sep" />
        <select
          aria-label="查询连接"
          disabled={!!running}
          className="dbsel"
          value={connection?.id ?? ''}
          onChange={(e) => switchTo(connections.find((c) => c.id === Number(e.target.value))!)}
        >
          {!connection && (
            <option value="" disabled>
              请先连接数据库
            </option>
          )}
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {mysql ? (
          <select
            aria-label="当前库"
            className="dbsel"
            value={currentDb ?? ''}
            disabled={!ready || !!running}
            onChange={(e) => execute('USE `' + e.target.value.replaceAll('`', '``') + '`')}
          >
            {!currentDb && (
              <option value="" disabled>
                {ready ? '选择当前库' : '等待连接…'}
              </option>
            )}
            {currentDb && !databases.includes(currentDb) && <option>{currentDb}</option>}
            {databases.map((db) => (
              <option key={db}>{db}</option>
            ))}
          </select>
        ) : (
          connection && (
            <span className="dbsel">
              <Icon name="db" />
              main
            </span>
          )
        )}
      </div>
      <div className="editor" ref={host} />
      <div className="rtabs">
        <button className={'rtab' + (info || !current ? ' on' : '')} onClick={() => setInfo(true)}>
          信息
        </button>
        {!!current?.result?.columns.length && (
          <button className={'rtab' + (!info ? ' on' : '')} onClick={() => setInfo(false)}>
            结果
          </button>
        )}
      </div>
      {!current ? (
        <div className="empty">{connection ? `按 ${shortcut} 运行 SQL` : '请先新建连接'}</div>
      ) : !info && current.result ? (
        <Results result={current.result} />
      ) : (
        <pre className={'message' + (!current.result ? ' st-err' : '')}>{current.message}</pre>
      )}
    </div>
  )
}
