import { useEffect, useRef, useState } from 'react'
import { basicSetup, EditorView } from 'codemirror'
import { keymap, placeholder } from '@codemirror/view'
import { Compartment, Prec } from '@codemirror/state'
import { sql as sqlLang, MySQL } from '@codemirror/lang-sql'
import { format as formatSql } from 'sql-formatter'
import type {
  Cell,
  Connection,
  QueryResult,
  SavedQuery,
  SchemaSummary,
  StatementResult
} from '../../../shared/api'
import { Icon, Results } from './Common'

interface Props {
  active: boolean
  initialSql?: string
  savedQueryId?: number
  savedName?: string
  connection?: Connection
  connections: Connection[]
  databases: string[]
  currentDb?: string
  schema: SchemaSummary
  switchTo: (connection: Connection) => void
  completed: (id: number, sql: string) => void
  onSaved: (saved: SavedQuery) => void
  onDirtyChange?: (dirty: boolean) => void
  onExportResult: (columns: string[], rows: Cell[][]) => void
  onChartResult: (columns: string[], rows: Cell[][]) => void
  onNotice: (text: string) => void
}

export default function Query({
  active,
  initialSql = '',
  savedQueryId,
  savedName,
  connection,
  connections,
  databases,
  currentDb,
  schema,
  switchTo,
  completed,
  onSaved,
  onDirtyChange,
  onExportResult,
  onChartResult,
  onNotice
}: Props): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const runRef = useRef<() => void>(() => {})
  const saveRef = useRef<() => void>(() => {})
  const lastSavedText = useRef<string>(initialSql)
  const [langComp] = useState(() => new Compartment())
  const [running, setRunning] = useState<Connection>()
  const [profileEnabled, setProfileEnabled] = useState(false)
  const [editorHeight, setEditorHeight] = useState(230)
  const [filePath, setFilePath] = useState<string>()
  const [queryId, setQueryId] = useState<number | undefined>(savedQueryId)
  const [queryTitle, setQueryTitle] = useState(savedName ?? '')
  const [saveAsMode, setSaveAsMode] = useState(false)
  const [saveDialog, setSaveDialog] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [reconnectedWarn, setReconnectedWarn] = useState(false)

  const connected = !!connection?.connected
  const ready = connected && currentDb !== undefined
  const [last, setLast] = useState<{
    id: number
    message: string
    result?: QueryResult
    results: StatementResult[]
    profile?: StatementResult
  }>()
  const [activeResTab, setActiveResTab] = useState<string>('info')

  const current = last?.id === connection?.id ? last : undefined
  const shortcut = window.navidog.isMac ? '⌘ Enter' : 'Ctrl + Enter'
  const saveShortcut = window.navidog.isMac ? '⌘S' : 'Ctrl+S'

  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      doc: initialSql,
      extensions: [
        Prec.highest(
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                runRef.current()
                return true
              }
            },
            {
              key: 'Mod-s',
              run: () => {
                saveRef.current()
                return true
              }
            }
          ])
        ),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            const isDirty = u.state.doc.toString() !== lastSavedText.current
            setDirty(isDirty)
            onDirtyChange?.(isDirty)
          }
        }),
        basicSetup,
        langComp.of(sqlLang({ dialect: MySQL })),
        placeholder('输入 MySQL 语句，支持 DELIMITER 存储过程脚本，或选中一段语句运行…')
      ]
    })
    editor.current = view
    return () => view.destroy()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [langComp])

  useEffect(() => {
    editor.current?.dispatch({
      effects: langComp.reconfigure(
        sqlLang({
          dialect: MySQL,
          schema,
          defaultSchema: currentDb || undefined
        })
      )
    })
  }, [langComp, schema, currentDb])

  useEffect(() => {
    if (active) {
      editor.current?.requestMeasure()
      editor.current?.focus()
    }
  }, [active])

  function getSelectedOrAll(): { text: string; from: number; to: number; hasSelection: boolean } {
    const view = editor.current
    if (!view) return { text: '', from: 0, to: 0, hasSelection: false }
    const { doc, selection } = view.state
    const { from, to } = selection.main
    if (from === to) return { text: doc.toString(), from: 0, to: doc.length, hasSelection: false }
    return { text: doc.sliceString(from, to), from, to, hasSelection: true }
  }

  async function run(): Promise<void> {
    if (!connection || !ready || !editor.current || running) return
    const { text } = getSelectedOrAll()
    await execute(text)
  }

  async function quickSave(): Promise<void> {
    if (!editor.current) return
    if (queryId && queryTitle.trim()) {
      const sqlText = editor.current.state.doc.toString()
      const saved = await window.navidog.saveQuery({
        id: queryId,
        name: queryTitle.trim(),
        connectionId: connection?.id ?? null,
        database: currentDb ?? '',
        sql: sqlText
      })
      lastSavedText.current = sqlText
      setDirty(false)
      onDirtyChange?.(false)
      onSaved(saved)
      onNotice(`已保存查询「${saved.name}」`)
      return
    }
    setSaveAsMode(false)
    setSaveDialog(true)
  }

  async function saveToLibrary(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!editor.current || !queryTitle.trim()) return
    const sqlText = editor.current.state.doc.toString()
    const saved = await window.navidog.saveQuery({
      id: saveAsMode ? undefined : queryId,
      name: queryTitle.trim(),
      connectionId: connection?.id ?? null,
      database: currentDb ?? '',
      sql: sqlText
    })
    setQueryId(saved.id)
    lastSavedText.current = sqlText
    setDirty(false)
    onDirtyChange?.(false)
    setSaveDialog(false)
    onSaved(saved)
    onNotice(`已保存查询「${saved.name}」`)
  }

  async function runExplain(): Promise<void> {
    if (!connection || !ready || running) return
    const { text } = getSelectedOrAll()
    if (!text.trim()) return
    const id = connection.id
    setRunning(connection)
    setReconnectedWarn(false)
    try {
      const result = await window.navidog.explain(id, text)
      const list = result.results?.length
        ? result.results
        : [
            {
              sql: 'EXPLAIN',
              columns: result.columns,
              rows: result.rows,
              rowCount: result.rowCount,
              ms: result.ms
            }
          ]
      setLast({
        id,
        result,
        results: list,
        message: `EXPLAIN 完成 · ${result.rowCount} 行 · ${result.ms} ms\n\n${text}`
      })
      setActiveResTab('r0')
    } catch (e) {
      setLast({ id, results: [], message: String(e) })
      setActiveResTab('info')
    } finally {
      setRunning(undefined)
      completed(id, 'EXPLAIN ' + text)
    }
  }

  function beautify(): void {
    const view = editor.current
    if (!view) return
    const { text, from, to } = getSelectedOrAll()
    if (!text.trim()) return
    try {
      const formatted = formatSql(text, { language: 'mysql', keywordCase: 'upper' })
      view.dispatch({ changes: { from, to, insert: formatted } })
    } catch (e) {
      onNotice('SQL 格式化失败：' + String(e))
    }
  }

  async function openSqlFile(): Promise<void> {
    const path = await window.navidog.chooseFile({
      title: '打开 SQL 脚本',
      filters: [{ name: 'SQL', extensions: ['sql', 'txt'] }]
    })
    if (!path || !editor.current) return
    const text = await window.navidog.readTextFile(path)
    editor.current.dispatch({
      changes: { from: 0, to: editor.current.state.doc.length, insert: text }
    })
    setFilePath(path)
    onNotice('已打开 ' + path)
  }

  async function saveToFile(): Promise<void> {
    if (!editor.current) return
    const target =
      filePath ??
      (await window.navidog.chooseSaveFile({
        title: '导出 SQL 文件',
        defaultPath: (queryTitle || 'query') + '.sql',
        filters: [{ name: 'SQL', extensions: ['sql'] }]
      }))
    if (!target) return
    await window.navidog.writeTextFile(target, editor.current.state.doc.toString())
    setFilePath(target)
    onNotice('已导出至 ' + target)
  }

  async function stop(): Promise<void> {
    if (!running) return
    try {
      await window.navidog.cancel(running.id)
    } catch (e) {
      setLast({ id: running.id, results: [], message: String(e) })
      setActiveResTab('info')
    }
  }

  async function execute(text: string): Promise<void> {
    if (!connection || !ready || running) return
    const id = connection.id
    setRunning(connection)
    setReconnectedWarn(false)
    try {
      const result = await window.navidog.query(id, text, { profile: profileEnabled })
      if (result.reconnected) setReconnectedWarn(true)
      const list = result.results?.length
        ? result.results
        : [
            {
              sql: text,
              columns: result.columns,
              rows: result.rows,
              rowCount: result.rowCount,
              ms: result.ms
            }
          ]
      const summary = list
        .map(
          (r, i) =>
            `[语句 ${i + 1}] ${r.sql.slice(0, 120)}${r.sql.length > 120 ? '…' : ''}\n> OK · ${r.rowCount} 行 · ${r.ms} ms`
        )
        .join('\n\n')
      setLast({
        id,
        result,
        results: list,
        profile: result.profile,
        message: summary
      })
      const firstGridIdx = list.findIndex((r) => r.columns.length > 0)
      setActiveResTab(firstGridIdx >= 0 ? `r${firstGridIdx}` : 'info')
    } catch (e) {
      setLast({ id, results: [], message: String(e) })
      setActiveResTab('info')
    } finally {
      setRunning(undefined)
      if (text.trim()) completed(id, text)
    }
  }

  useEffect(() => {
    runRef.current = () => void run()
    saveRef.current = () => void quickSave()
  })

  function startResize(e: React.MouseEvent): void {
    e.preventDefault()
    const startY = e.clientY
    const startH = editorHeight
    const onMove = (ev: MouseEvent): void => {
      setEditorHeight(Math.max(90, Math.min(520, startH + ev.clientY - startY)))
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const gridResults = (current?.results ?? []).filter((r) => r.columns.length > 0)
  const selectedGrid =
    activeResTab === 'profile'
      ? current?.profile
      : activeResTab.startsWith('r')
        ? gridResults[Number(activeResTab.slice(1))]
        : undefined

  return (
    <div
      className={'pane' + (active ? ' active' : '')}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          void run()
        } else if (e.key.toLowerCase() === 's' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          void quickSave()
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
        <button
          className="sb-btn st-err"
          disabled={!running}
          onClick={stop}
          title={running ? '停止 · ' + running.name : '停止当前查询'}
        >
          <Icon name="stop" />
          停止
        </button>
        <button
          className="sb-btn"
          disabled={!connection || !ready || !!running}
          onClick={runExplain}
          title="执行 EXPLAIN 查看执行计划"
        >
          <Icon name="explain" />
          解释
        </button>
        <button
          className={'sb-btn' + (profileEnabled ? ' primary' : '')}
          onClick={() => setProfileEnabled((v) => !v)}
          title="开启 SHOW PROFILE 剖析耗时"
        >
          剖析{profileEnabled ? ' ✓' : ''}
        </button>
        <button className="sb-btn" onClick={beautify} title="美化 MySQL 语句">
          <Icon name="wand" />
          美化 SQL
        </button>
        <div className="tb-sep" />
        <button
          className={'sb-btn' + (dirty ? ' primary' : '')}
          onClick={() => void quickSave()}
          title={`保存 SQL 查询 (${saveShortcut})`}
        >
          <Icon name="save" />
          保存{dirty ? ' *' : ''}
        </button>
        <button
          className="sb-btn"
          onClick={() => {
            setSaveAsMode(true)
            setSaveDialog(true)
          }}
          title="另存为一条新的保存查询"
        >
          另存为
        </button>
        <button className="sb-btn" onClick={openSqlFile} title="从本地打开 .sql 脚本">
          <Icon name="folder" />
          打开文件
        </button>
        <button className="sb-btn" onClick={saveToFile} title="导出到本地 .sql 文件">
          导出 .sql
        </button>
        <div className="tb-sep" />
        <select
          aria-label="查询连接"
          disabled={!!running}
          className="dbsel"
          value={connection?.id ?? ''}
          onChange={(e) => {
            const target = connections.find((c) => c.id === Number(e.target.value))
            if (target) switchTo(target)
          }}
        >
          {!connection && (
            <option value="" disabled>
              请先打开连接
            </option>
          )}
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.connected ? '' : '（未连接）'}
            </option>
          ))}
        </select>
        <select
          aria-label="当前库"
          className="dbsel"
          value={currentDb ?? ''}
          disabled={!connection || !ready || !!running}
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
      </div>

      {reconnectedWarn && (
        <div className="notice-bar">
          <span>连接曾在空闲时断开并已自动重连；之前的会话变量（SET @x）或临时表已重置。</span>
          <button className="sb-btn" onClick={() => setReconnectedWarn(false)}>
            知道了
          </button>
        </div>
      )}

      <div className="editor" ref={host} style={{ height: editorHeight }} />
      <div className="splitter" onMouseDown={startResize} title="拖拽调整编辑器高度" />

      <div className="rtabs">
        <button
          className={'rtab' + (activeResTab === 'info' || !current ? ' on' : '')}
          onClick={() => setActiveResTab('info')}
        >
          信息
        </button>
        {gridResults.map((r, i) => (
          <button
            key={i}
            className={'rtab' + (activeResTab === `r${i}` ? ' on' : '')}
            onClick={() => setActiveResTab(`r${i}`)}
          >
            结果 {i + 1} ({r.rowCount})
          </button>
        ))}
        {current?.profile && (
          <button
            className={'rtab' + (activeResTab === 'profile' ? ' on' : '')}
            onClick={() => setActiveResTab('profile')}
          >
            剖析
          </button>
        )}
      </div>

      {!current ? (
        <div className="empty">
          {ready
            ? `按 ${shortcut} 运行 SQL，按 ${saveShortcut} 保存查询`
            : connection
              ? '请先在左侧打开此连接后再执行查询'
              : '请先新建并打开 MySQL 连接'}
        </div>
      ) : selectedGrid ? (
        <Results
          result={selectedGrid}
          onExport={() => onExportResult(selectedGrid.columns, selectedGrid.rows)}
          onChart={() => onChartResult(selectedGrid.columns, selectedGrid.rows)}
        />
      ) : (
        <pre className={'message' + (!current.result ? ' st-err' : '')}>{current.message}</pre>
      )}

      {saveDialog && (
        <dialog open className="sheet" style={{ width: 420 }}>
          <form onSubmit={saveToLibrary}>
            <h3>{saveAsMode ? '另存为查询' : '保存 SQL 查询'}</h3>
            <fieldset className="form">
              <label htmlFor="qname">查询名称</label>
              <input
                id="qname"
                required
                autoFocus
                value={queryTitle}
                onChange={(e) => setQueryTitle(e.target.value)}
                placeholder="例如：月度营收统计"
              />
              <label>归属位置</label>
              <span style={{ color: 'var(--text2)', fontSize: 12 }}>
                {connection ? `${connection.name} › ${currentDb || '通用'}` : '通用查询'}
              </span>
            </fieldset>
            <div className="sheet-foot">
              <span className="tb-spacer" />
              <button type="button" className="btn" onClick={() => setSaveDialog(false)}>
                取消
              </button>
              <button className="btn blue" disabled={!queryTitle.trim()}>
                保存
              </button>
            </div>
          </form>
        </dialog>
      )}
    </div>
  )
}
