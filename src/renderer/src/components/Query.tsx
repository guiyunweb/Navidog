import { useEffect, useRef, useState } from 'react'
import { basicSetup, EditorView } from 'codemirror'
import { keymap, placeholder } from '@codemirror/view'
import { Prec } from '@codemirror/state'
import { sql, SQLite } from '@codemirror/lang-sql'
import type { Connection, QueryResult } from '../../../shared/api'
import { Icon, Results } from './Common'

interface Props {
  active: boolean
  connection?: Connection
  connections: Connection[]
  switchTo: (connection: Connection) => void
  completed: (id: number, sql: string) => void
}

export default function Query({
  active,
  connection,
  connections,
  switchTo,
  completed
}: Props): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const runRef = useRef<() => void>(() => {})
  const [running, setRunning] = useState(false)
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
        sql({ dialect: SQLite }),
        placeholder('输入 SQL，或选中一段语句运行…')
      ]
    })
    editor.current = view
    return () => view.destroy()
  }, [])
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
    const id = connection.id
    setRunning(true)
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
      setRunning(false)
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
          disabled={!connection || running}
          onClick={run}
          title={shortcut}
        >
          <Icon name="play" />
          {running ? '执行中…' : '运行'}
        </button>
        <div className="tb-sep" />
        <select
          aria-label="查询连接"
          className="dbsel"
          value={connection?.id ?? ''}
          onChange={(e) => switchTo(connections[e.target.selectedIndex])}
        >
          {!connection && <option value="">请先连接 SQLite</option>}
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {connection && (
          <span className="dbsel">
            <Icon name="db" />
            main
          </span>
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
