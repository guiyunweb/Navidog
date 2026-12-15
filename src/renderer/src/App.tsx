import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Cell,
  Connection,
  ObjectItem,
  ObjectKind,
  SavedQuery,
  SchemaSummary,
  TableFilter,
  TableInfo,
  TableSort
} from '../../shared/api'
import { ContextMenu, Icon, Search, type MenuItem } from './components/Common'
import Connect from './components/Connect'
import DataGrid from './components/DataGrid'
import History from './components/History'
import Inspector from './components/Inspector'
import Objects, { type BrowseKind } from './components/Objects'
import Query from './components/Query'
import TableDesigner from './components/TableDesigner'
import { AutoRunPane, BackupPane, ChartPane, ErModelPane } from './components/Tools'
import { ExportModal, ImportModal } from './components/TransferModals'
import { COLOR_HEX } from './utils'

type ThemeMode = 'auto' | 'light' | 'dark'

type WorkspaceTab =
  | { id: 'objects'; kind: 'objects'; title: '对象'; icon: 'table' }
  | { id: 'history'; kind: 'history'; title: '历史日志'; icon: 'history' }
  | {
      id: string
      kind: 'query'
      title: string
      icon: 'query'
      initialSql?: string
      savedQueryId?: number
      savedName?: string
      dirty?: boolean
    }
  | {
      id: string
      kind: 'data'
      title: string
      icon: 'table'
      connectionId: number
      database: string
      table: string
    }
  | {
      id: string
      kind: 'design'
      title: string
      icon: 'design'
      connectionId: number
      database: string
      table?: string
    }
  | { id: 'backup'; kind: 'backup'; title: '备份'; icon: 'backup' }
  | { id: 'autorun'; kind: 'autorun'; title: '自动运行'; icon: 'clock' }
  | { id: 'model'; kind: 'model'; title: 'ER 模型'; icon: 'model' }
  | { id: 'chart'; kind: 'chart'; title: '图表'; icon: 'chart' }

const api = window.navidog

function identifier(name: string): string {
  return '`' + name.replaceAll('`', '``') + '`'
}

export default function App(): React.JSX.Element {
  const [tabs, setTabs] = useState<WorkspaceTab[]>([
    { id: 'objects', kind: 'objects', title: '对象', icon: 'table' },
    { id: 'query-1', kind: 'query', title: '查询', icon: 'query' },
    { id: 'history', kind: 'history', title: '历史日志', icon: 'history' }
  ])
  const [activeTabId, setActiveTabId] = useState<string>('objects')
  const nextTabSeq = useRef(2)

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('navidog-theme')
    return saved === 'light' || saved === 'dark' ? saved : 'auto'
  })
  const [side, setSide] = useState(true)
  const [inspector, setInspector] = useState(true)

  const [connectModal, setConnectModal] = useState<{
    open: boolean
    locked?: Connection
    editing?: Connection
  }>({ open: false })
  const [exportModal, setExportModal] = useState<{
    mode: 'table' | 'database' | 'result'
    database?: string
    table?: string
    filters?: TableFilter[]
    sort?: TableSort
    columns?: string[]
    rows?: Cell[][]
  }>()
  const [importModal, setImportModal] = useState<{ database: string; table?: string }>()
  const [chartSource, setChartSource] = useState<{
    title: string
    columns: string[]
    rows: Cell[][]
  }>()

  const [connections, setConnections] = useState<Connection[]>([])
  const [connection, setConnection] = useState<Connection>()
  const [databases, setDatabases] = useState<string[]>([])
  const [currentDb, setCurrentDb] = useState<string>()
  const [browse, setBrowse] = useState<string>()
  const database = browse ?? currentDb ?? ''

  const [objectKind, setObjectKind] = useState<BrowseKind>('table')
  const [tables, setTables] = useState<TableInfo[]>([])
  const [objects, setObjects] = useState<ObjectItem[]>([])
  const [selectedName, setSelectedName] = useState('')
  const [schema, setSchema] = useState<SchemaSummary>({})
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([])

  const [expanded, setExpanded] = useState(true)
  const [expandedCategory, setExpandedCategory] = useState<'table' | 'savedQuery' | ''>('table')
  const [search, setSearch] = useState('')
  const [treeFilter, setTreeFilter] = useState('')
  const [error, setError] = useState('')
  const [last, setLast] = useState('')
  const [toast, setToast] = useState('')
  const [revision, refresh] = useState(0)
  const [treeMenu, setTreeMenu] = useState<{ x: number; y: number; items: MenuItem[] }>()

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0]

  const notify = useCallback((msg: string) => {
    setToast(msg)
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 3200)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    localStorage.setItem('navidog-theme', theme)
    if (theme === 'auto') document.documentElement.removeAttribute('data-theme')
    else document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  const loadSavedQueries = useCallback(() => {
    api
      .savedQueries()
      .then(setSavedQueries)
      .catch(() => {})
  }, [])

  useEffect(() => {
    let active = true
    api
      .connections()
      .then((items) => {
        if (!active) return
        setConnections(items)
        // Select the first connection without auto-connecting so user sees closed/open state cleanly
        if (items[0]) setConnection(items[0])
      })
      .catch((e) => setError(String(e)))
    loadSavedQueries()
    return () => {
      active = false
    }
  }, [loadSavedQueries])

  useEffect(() => {
    if (!connection?.connected) return
    let active = true
    api
      .currentDatabase(connection.id)
      .then((cur) => active && setCurrentDb(cur))
      .catch((e) => active && setError(String(e)))
    api
      .listDatabases(connection.id)
      .then((names) => active && setDatabases(names))
      .catch((e) => active && setError(String(e)))
    return () => {
      active = false
    }
  }, [connection, revision])

  useEffect(() => {
    if (!connection?.connected) return
    if (!database && objectKind !== 'user') return
    let active = true
    if (database) {
      api
        .listTables(connection.id, database)
        .then((items) => {
          if (active) {
            setError('')
            setTables(items)
          }
        })
        .catch((e) => {
          if (active) {
            setError(String(e))
            setTables([])
          }
        })
      api
        .schemaSummary(connection.id, database)
        .then((s) => active && setSchema(s))
        .catch(() => active && setSchema({}))
    }
    if (objectKind !== 'table' && objectKind !== 'savedQuery') {
      api
        .listObjects(connection.id, objectKind, database)
        .then((items) => active && setObjects(items))
        .catch((e) => {
          if (active) {
            setError(String(e))
            setObjects([])
          }
        })
    }
    return () => {
      active = false
    }
  }, [connection, database, objectKind, revision])

  const scopedSavedQueries = useMemo(() => {
    return savedQueries.filter((q) => {
      if (connection && q.connectionId !== null && q.connectionId !== connection.id) return false
      if (database && q.database && q.database !== database) return false
      return true
    })
  }, [savedQueries, connection, database])

  async function openConnection(c: Connection): Promise<void> {
    if (c.needsPassword || c.needsSshSecret) {
      setConnectModal({ open: true, locked: c })
      return
    }
    setError('')
    try {
      await api.openConnection(c.id)
      const opened: Connection = { ...c, connected: true, needsPassword: false }
      setConnections((prev) => prev.map((item) => (item.id === c.id ? opened : item)))
      setConnection(opened)
      setBrowse(undefined)
      setCurrentDb(undefined)
      setTables([])
      setObjects([])
      setSelectedName('')
      setExpanded(true)
      refresh((n) => n + 1)
      notify(`已打开连接「${c.name}」`)
    } catch (e) {
      setError(String(e))
    }
  }

  async function closeConnection(c: Connection): Promise<void> {
    await api.disconnect(c.id)
    const closed: Connection = { ...c, connected: false }
    setConnections((prev) => prev.map((item) => (item.id === c.id ? closed : item)))
    if (connection?.id === c.id) {
      setConnection(closed)
      setExpanded(false)
      setDatabases([])
      setCurrentDb(undefined)
      setBrowse(undefined)
      setTables([])
      setObjects([])
      setSchema({})
      setSelectedName('')
    }
    notify(`已关闭连接「${c.name}」`)
  }

  function selectConnection(c: Connection): void {
    setError('')
    setSelectedName('')
    setBrowse('')
    if (connection?.id !== c.id) {
      setTables([])
      setObjects([])
      setDatabases([])
      setCurrentDb(undefined)
      setConnection(c)
      setExpanded(Boolean(c.connected))
    } else if (c.connected) {
      setExpanded((v) => !v)
    }
  }

  function switchTo(c: Connection): void {
    if (!c.connected) {
      void openConnection(c)
      return
    }
    setError('')
    if (connection?.id !== c.id) {
      setTables([])
      setObjects([])
      setSelectedName('')
      setSearch('')
      setDatabases([])
      setBrowse(undefined)
      setCurrentDb(undefined)
      setConnection(c)
    } else {
      refresh((n) => n + 1)
    }
    setExpanded(true)
  }

  function ensureSingletonTab(
    tab: Extract<
      WorkspaceTab,
      { id: 'objects' | 'history' | 'backup' | 'autorun' | 'model' | 'chart' }
    >
  ): void {
    setTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]))
    setActiveTabId(tab.id)
  }

  function openNewQueryTab(opts?: {
    sql?: string
    title?: string
    savedQueryId?: number
    savedName?: string
  }): void {
    if (opts?.savedQueryId) {
      const existing = tabs.find((t) => t.kind === 'query' && t.savedQueryId === opts.savedQueryId)
      if (existing) {
        setActiveTabId(existing.id)
        return
      }
    }
    const seq = nextTabSeq.current++
    const id = `query-${seq}`
    const title = opts?.title ?? (opts?.savedName ? opts.savedName : `查询 ${seq}`)
    setTabs((prev) => [
      ...prev,
      {
        id,
        kind: 'query',
        title,
        icon: 'query',
        initialSql: opts?.sql,
        savedQueryId: opts?.savedQueryId,
        savedName: opts?.savedName
      }
    ])
    setActiveTabId(id)
  }

  function openTableTab(tableName: string, db = database): void {
    if (!connection?.connected || !db) return
    setSelectedName(tableName)
    const id = `data:${connection.id}:${db}:${tableName}`
    setTabs((prev) =>
      prev.some((t) => t.id === id)
        ? prev
        : [
            ...prev,
            {
              id,
              kind: 'data',
              title: tableName,
              icon: 'table',
              connectionId: connection.id,
              database: db,
              table: tableName
            }
          ]
    )
    setActiveTabId(id)
  }

  function openDesignTab(tableName?: string, db = database): void {
    if (!connection?.connected || !db) return
    const id = tableName
      ? `design:${connection.id}:${db}:${tableName}`
      : `design:new:${nextTabSeq.current++}`
    setTabs((prev) =>
      prev.some((t) => t.id === id)
        ? prev
        : [
            ...prev,
            {
              id,
              kind: 'design',
              title: tableName ? `设计 · ${tableName}` : '新建表',
              icon: 'design',
              connectionId: connection.id,
              database: db,
              table: tableName
            }
          ]
    )
    setActiveTabId(id)
  }

  function closeTab(id: string): void {
    if (id === 'objects' || id === 'history') return
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id)
      const next = prev.filter((t) => t.id !== id)
      if (activeTabId === id) {
        const fallback = next[Math.max(0, idx - 1)] ?? next[0]
        setActiveTabId(fallback?.id ?? 'objects')
      }
      return next
    })
  }

  async function duplicateTable(name: string): Promise<void> {
    if (!connection?.connected || !database) return
    const copyName = window.prompt('输入复制后的新表名：', `${name}_copy`)
    if (!copyName?.trim()) return
    try {
      await api.execDdl(
        connection.id,
        database,
        `CREATE TABLE ${identifier(database)}.${identifier(copyName.trim())} LIKE ${identifier(database)}.${identifier(name)}`
      )
      notify(`已复制表结构 → ${copyName.trim()}`)
      refresh((n) => n + 1)
    } catch (e) {
      setError(String(e))
    }
  }

  async function truncateTable(name: string): Promise<void> {
    if (!connection?.connected || !database) return
    if (!window.confirm(`确定清空表 ${database}.${name} 的所有数据？此操作不可撤销。`)) return
    try {
      await api.execDdl(
        connection.id,
        database,
        `TRUNCATE TABLE ${identifier(database)}.${identifier(name)}`
      )
      notify(`已清空表 ${name}`)
      refresh((n) => n + 1)
    } catch (e) {
      setError(String(e))
    }
  }

  async function dropObject(kind: ObjectKind, name: string): Promise<void> {
    if (!connection?.connected || (!database && kind !== 'user')) return
    if (!window.confirm(`确定永久删除 ${kind}「${name}」？此操作不可撤销。`)) return
    const sqlMap: Record<ObjectKind, string> = {
      table: `DROP TABLE ${identifier(database)}.${identifier(name)}`,
      view: `DROP VIEW ${identifier(database)}.${identifier(name)}`,
      function: `DROP FUNCTION ${identifier(database)}.${identifier(name)}`,
      procedure: `DROP PROCEDURE ${identifier(database)}.${identifier(name)}`,
      trigger: `DROP TRIGGER ${identifier(database)}.${identifier(name)}`,
      event: `DROP EVENT ${identifier(database)}.${identifier(name)}`,
      user: ''
    }
    const sql = sqlMap[kind]
    if (!sql) return
    try {
      await api.execDdl(connection.id, database, sql)
      notify(`已删除 ${name}`)
      setSelectedName('')
      refresh((n) => n + 1)
    } catch (e) {
      setError(String(e))
    }
  }

  async function handleRenameSavedQuery(q: SavedQuery): Promise<void> {
    const nextName = window.prompt('重命名查询：', q.name)
    if (!nextName?.trim() || nextName.trim() === q.name) return
    await api.saveQuery({ ...q, name: nextName.trim() })
    setTabs((prev) =>
      prev.map((t) =>
        t.kind === 'query' && t.savedQueryId === q.id
          ? { ...t, title: nextName.trim(), savedName: nextName.trim() }
          : t
      )
    )
    loadSavedQueries()
    notify(`已重命名为「${nextName.trim()}」`)
  }

  async function handleDeleteSavedQuery(q: SavedQuery): Promise<void> {
    if (!window.confirm(`确定删除已保存查询「${q.name}」？`)) return
    await api.deleteSavedQuery(q.id)
    loadSavedQueries()
    notify(`已删除查询「${q.name}」`)
  }

  async function handleDeleteConnection(c: Connection): Promise<void> {
    if (!window.confirm(`确定删除连接「${c.name}」？`)) return
    await api.deleteConnection(c.id)
    setConnections((prev) => prev.filter((item) => item.id !== c.id))
    if (connection?.id === c.id) {
      setConnection(undefined)
      setDatabases([])
      setCurrentDb(undefined)
      setBrowse(undefined)
      setTables([])
      setObjects([])
      setSchema({})
    }
    notify(`已删除连接「${c.name}」`)
  }

  function completed(id: number, sql: string): void {
    setLast(sql)
    if (id === connection?.id) {
      setCurrentDb(undefined)
      if (!browse) setTables([])
      refresh((n) => n + 1)
    }
  }

  function openChart(title: string, columns: string[], rows: Cell[][]): void {
    setChartSource({ title, columns, rows })
    ensureSingletonTab({ id: 'chart', kind: 'chart', title: '图表', icon: 'chart' })
  }

  function copyText(text: string): void {
    void navigator.clipboard.writeText(text).then(() => notify('已复制到剪贴板'))
  }

  const visible = (name: string): boolean => name.toLowerCase().includes(treeFilter.toLowerCase())

  const groups = useMemo(() => {
    const set = new Set<string>()
    for (const c of connections) {
      if (c.mysql.group) set.add(c.mysql.group)
    }
    return [...set]
  }, [connections])

  const groupedConnections = useMemo(() => {
    const map = new Map<string, Connection[]>()
    for (const c of connections) {
      const g = c.mysql.group || ''
      const list = map.get(g) ?? []
      list.push(c)
      map.set(g, list)
    }
    return [...map.entries()].sort(([a], [b]) =>
      a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)
    )
  }, [connections])

  function cycleTheme(): void {
    setTheme((t) => (t === 'auto' ? 'light' : t === 'light' ? 'dark' : 'auto'))
  }

  return (
    <div className="win">
      <header role="toolbar" className={'toolbar' + (api.isMac ? ' mac' : '')}>
        <button
          aria-label="边栏"
          title="显示/隐藏边栏"
          className={'icon-btn' + (side ? ' on' : '')}
          onClick={() => setSide(!side)}
        >
          <Icon name="sidebar" />
        </button>
        <div className="tb-sep" />
        <button className="tb-btn" onClick={() => setConnectModal({ open: true })}>
          <Icon name="plug" />
          <span>连接</span>
        </button>
        <button className="tb-btn" onClick={() => openNewQueryTab()}>
          <Icon name="query" />
          <span>新建查询</span>
        </button>
        <div className="tb-sep" />
        {(
          [
            ['table', 'table', '表'],
            ['view', 'view', '视图'],
            ['function', 'fx', '函数'],
            ['user', 'user', '用户'],
            ['trigger', 'more', '其它'],
            ['savedQuery', 'save', '查询']
          ] as const
        ).map(([k, icon, label]) => (
          <button
            key={k}
            className={'tb-btn' + (activeTabId === 'objects' && objectKind === k ? ' active' : '')}
            onClick={() => {
              setObjectKind(k)
              setSelectedName('')
              setActiveTabId('objects')
            }}
          >
            <Icon name={icon} />
            <span>{label}</span>
          </button>
        ))}
        <div className="tb-sep" />
        <button
          className={'tb-btn' + (activeTabId === 'backup' ? ' active' : '')}
          onClick={() =>
            ensureSingletonTab({ id: 'backup', kind: 'backup', title: '备份', icon: 'backup' })
          }
        >
          <Icon name="backup" />
          <span>备份</span>
        </button>
        <button
          className={'tb-btn' + (activeTabId === 'autorun' ? ' active' : '')}
          onClick={() =>
            ensureSingletonTab({ id: 'autorun', kind: 'autorun', title: '自动运行', icon: 'clock' })
          }
        >
          <Icon name="clock" />
          <span>自动运行</span>
        </button>
        <button
          className={'tb-btn' + (activeTabId === 'model' ? ' active' : '')}
          onClick={() =>
            ensureSingletonTab({ id: 'model', kind: 'model', title: 'ER 模型', icon: 'model' })
          }
        >
          <Icon name="model" />
          <span>模型</span>
        </button>
        <button
          className={'tb-btn' + (activeTabId === 'history' ? ' active' : '')}
          onClick={() => setActiveTabId('history')}
        >
          <Icon name="history" />
          <span>历史日志</span>
        </button>
        <button
          className={'tb-btn' + (activeTabId === 'chart' ? ' active' : '')}
          onClick={() =>
            ensureSingletonTab({ id: 'chart', kind: 'chart', title: '图表', icon: 'chart' })
          }
        >
          <Icon name="chart" />
          <span>图表</span>
        </button>
        <div className="tb-spacer" />
        <Search
          style="search"
          label="搜索对象"
          value={search}
          change={(value) => {
            setActiveTabId('objects')
            setSearch(value)
          }}
        />
        <button
          aria-label="切换主题"
          title={`当前主题：${theme === 'auto' ? '跟随系统' : theme === 'dark' ? '深色' : '浅色'}（点击切换）`}
          className="icon-btn"
          onClick={cycleTheme}
        >
          <Icon name={theme === 'dark' ? 'moon' : 'sun'} />
        </button>
        <button
          aria-label="信息面板"
          title="显示/隐藏信息面板"
          className={'icon-btn' + (inspector ? ' on' : '')}
          onClick={() => setInspector(!inspector)}
        >
          <Icon name="inspector" />
        </button>
      </header>

      <main className="main">
        {side && (
          <aside className="side">
            <div className="side-head-row">
              <div className="side-h">我的连接</div>
              <button
                className="icon-btn"
                title="新建连接"
                aria-label="新建连接"
                onClick={() => setConnectModal({ open: true })}
              >
                <Icon name="plus" />
              </button>
            </div>
            <div className="tree">
              {groupedConnections.map(([groupName, groupConns]) => (
                <div key={groupName || '__root'}>
                  {groupName && <div className="side-group">{groupName}</div>}
                  {groupConns.map((c) => {
                    const current = c.id === connection?.id
                    const isOpen = current && !!c.connected && expanded
                    if (!visible(c.name) && !isOpen) return null
                    const colorHex = c.mysql.color ? COLOR_HEX[c.mysql.color] : ''
                    return (
                      <div key={c.id}>
                        <div
                          role="button"
                          tabIndex={0}
                          className={`node ${isOpen ? 'open' : ''} ${current && !database && !selectedName ? 'sel' : ''}`}
                          title={`${c.mysql.user}@${c.mysql.host}:${c.mysql.port}${c.connected ? '（已连接）' : '（未连接，双击打开）'}`}
                          aria-expanded={isOpen}
                          style={colorHex ? { borderLeft: `3px solid ${colorHex}` } : undefined}
                          onClick={() => selectConnection(c)}
                          onDoubleClick={() => {
                            if (c.connected) setExpanded(true)
                            else void openConnection(c)
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              if (c.connected) selectConnection(c)
                              else void openConnection(c)
                            }
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault()
                            setTreeMenu({
                              x: e.clientX,
                              y: e.clientY,
                              items: [
                                c.connected
                                  ? {
                                      label: '关闭连接',
                                      onClick: () => void closeConnection(c)
                                    }
                                  : {
                                      label: '打开连接',
                                      onClick: () => void openConnection(c)
                                    },
                                {
                                  label: '编辑连接…',
                                  onClick: () => setConnectModal({ open: true, editing: c })
                                },
                                { separator: true },
                                {
                                  label: '新建查询',
                                  onClick: () => {
                                    switchTo(c)
                                    openNewQueryTab()
                                  }
                                },
                                {
                                  label: '刷新',
                                  disabled: !c.connected,
                                  onClick: () => switchTo(c)
                                },
                                { separator: true },
                                {
                                  label: '删除连接',
                                  danger: true,
                                  onClick: () => void handleDeleteConnection(c)
                                }
                              ]
                            })
                          }}
                        >
                          <span
                            onClick={(e) => {
                              e.stopPropagation()
                              if (!c.connected) void openConnection(c)
                              else if (current) setExpanded((v) => !v)
                              else switchTo(c)
                            }}
                          >
                            <Icon name="chev" className="chev" />
                          </span>
                          <span className={'badge my ' + (c.connected ? 'on' : 'off')}>My</span>
                          <span className="ellipsis">{c.name}</span>
                          {colorHex && (
                            <span className="conn-color" style={{ background: colorHex }} />
                          )}
                          {c.connected && !error && <span className="dot" />}
                          <span className="node-actions" onClick={(e) => e.stopPropagation()}>
                            {c.connected ? (
                              <button
                                className="node-act"
                                title="关闭连接"
                                aria-label="关闭连接"
                                onClick={() => void closeConnection(c)}
                              >
                                <Icon name="stop" />
                              </button>
                            ) : (
                              <button
                                className="node-act"
                                title="打开连接"
                                aria-label="打开连接"
                                onClick={() => void openConnection(c)}
                              >
                                <Icon name="play" />
                              </button>
                            )}
                            <button
                              className="node-act"
                              title="编辑连接"
                              aria-label="编辑连接"
                              onClick={() => setConnectModal({ open: true, editing: c })}
                            >
                              <Icon name="design" />
                            </button>
                          </span>
                        </div>

                        {isOpen &&
                          databases.map((db) => {
                            const openDb = database === db
                            if (!visible(db) && !visible(c.name) && !openDb) return null
                            const dbQueries = savedQueries.filter(
                              (q) =>
                                (q.connectionId === null || q.connectionId === c.id) &&
                                (!q.database || q.database === db)
                            )
                            return (
                              <div key={db}>
                                <button
                                  className={
                                    'node database' +
                                    (openDb ? ' open' : '') +
                                    (openDb && !selectedName ? ' sel' : '')
                                  }
                                  aria-expanded={openDb}
                                  onClick={() => {
                                    setActiveTabId('objects')
                                    setBrowse(openDb ? '' : db)
                                    setTables([])
                                    setSelectedName('')
                                    setSearch('')
                                    setError('')
                                  }}
                                  onContextMenu={(e) => {
                                    e.preventDefault()
                                    setBrowse(db)
                                    setTreeMenu({
                                      x: e.clientX,
                                      y: e.clientY,
                                      items: [
                                        {
                                          label: '新建表…',
                                          onClick: () => openDesignTab(undefined, db)
                                        },
                                        { label: '新建查询', onClick: () => openNewQueryTab() },
                                        { separator: true },
                                        {
                                          label: '导出整库 SQL…',
                                          onClick: () =>
                                            setExportModal({ mode: 'database', database: db })
                                        },
                                        {
                                          label: '导入向导…',
                                          onClick: () => setImportModal({ database: db })
                                        },
                                        {
                                          label: '查看 ER 模型图',
                                          onClick: () => {
                                            setBrowse(db)
                                            ensureSingletonTab({
                                              id: 'model',
                                              kind: 'model',
                                              title: 'ER 模型',
                                              icon: 'model'
                                            })
                                          }
                                        },
                                        { separator: true },
                                        { label: '刷新', onClick: () => refresh((n) => n + 1) }
                                      ]
                                    })
                                  }}
                                >
                                  <Icon name="chev" className="chev" />
                                  <Icon name="db" className={'ico' + (openDb ? ' db-open' : '')} />
                                  <span className="ellipsis">{db}</span>
                                </button>

                                {openDb && (
                                  <>
                                    {/* 表 */}
                                    <button
                                      className={
                                        'node category' +
                                        (expandedCategory === 'table' ? ' open' : '')
                                      }
                                      onClick={() => {
                                        setObjectKind('table')
                                        setActiveTabId('objects')
                                        setExpandedCategory((prev) =>
                                          prev === 'table' ? '' : 'table'
                                        )
                                      }}
                                    >
                                      <Icon name="chev" className="chev" />
                                      <Icon name="table" className="ico" />
                                      <span>表</span>
                                      <span className="cnt">{tables.length}</span>
                                    </button>
                                    {expandedCategory === 'table' &&
                                      tables
                                        .filter(
                                          (t) => visible(t.name) || visible(c.name) || visible(db)
                                        )
                                        .map((t) => (
                                          <button
                                            key={t.name}
                                            className={
                                              'node child' +
                                              (activeTab.kind === 'data' &&
                                              activeTab.table === t.name &&
                                              activeTab.database === db
                                                ? ' sel'
                                                : '')
                                            }
                                            onClick={() => openTableTab(t.name, db)}
                                            onContextMenu={(e) => {
                                              e.preventDefault()
                                              setSelectedName(t.name)
                                              setTreeMenu({
                                                x: e.clientX,
                                                y: e.clientY,
                                                items: [
                                                  {
                                                    label: '打开表',
                                                    onClick: () => openTableTab(t.name, db)
                                                  },
                                                  {
                                                    label: '设计表',
                                                    onClick: () => openDesignTab(t.name, db)
                                                  },
                                                  {
                                                    label: '复制表结构',
                                                    onClick: () => duplicateTable(t.name)
                                                  },
                                                  { separator: true },
                                                  {
                                                    label: '导出表…',
                                                    onClick: () =>
                                                      setExportModal({
                                                        mode: 'table',
                                                        database: db,
                                                        table: t.name
                                                      })
                                                  },
                                                  {
                                                    label: '导入到表…',
                                                    onClick: () =>
                                                      setImportModal({
                                                        database: db,
                                                        table: t.name
                                                      })
                                                  },
                                                  { separator: true },
                                                  {
                                                    label: '清空表',
                                                    danger: true,
                                                    onClick: () => truncateTable(t.name)
                                                  },
                                                  {
                                                    label: '删除表…',
                                                    danger: true,
                                                    onClick: () => dropObject('table', t.name)
                                                  }
                                                ]
                                              })
                                            }}
                                          >
                                            <Icon className="ico" name="table" />
                                            <span className="ellipsis">{t.name}</span>
                                          </button>
                                        ))}

                                    {/* 视图 / 函数 / 事件 */}
                                    {(
                                      [
                                        ['view', 'view', '视图'],
                                        ['function', 'fx', '函数'],
                                        ['event', 'clock', '事件']
                                      ] as const
                                    ).map(([k, icon, label]) => (
                                      <button
                                        key={k}
                                        className="node category"
                                        onClick={() => {
                                          setObjectKind(k)
                                          setSelectedName('')
                                          setActiveTabId('objects')
                                        }}
                                      >
                                        <span style={{ width: 12, flex: 'none' }} />
                                        <Icon name={icon} className="ico" />
                                        <span>{label}</span>
                                      </button>
                                    ))}

                                    {/* 查询（当前库保存的 SQL） */}
                                    <button
                                      className={
                                        'node category' +
                                        (expandedCategory === 'savedQuery' ? ' open' : '')
                                      }
                                      onClick={() => {
                                        setObjectKind('savedQuery')
                                        setSelectedName('')
                                        setActiveTabId('objects')
                                        setExpandedCategory((prev) =>
                                          prev === 'savedQuery' ? '' : 'savedQuery'
                                        )
                                      }}
                                    >
                                      <Icon name="chev" className="chev" />
                                      <Icon name="query" className="ico" />
                                      <span>查询</span>
                                      {dbQueries.length > 0 && (
                                        <span className="cnt">{dbQueries.length}</span>
                                      )}
                                    </button>
                                    {expandedCategory === 'savedQuery' &&
                                      dbQueries.map((sq) => (
                                        <button
                                          key={sq.id}
                                          className="node category-item"
                                          title={sq.sql}
                                          onClick={() =>
                                            openNewQueryTab({
                                              sql: sq.sql,
                                              savedQueryId: sq.id,
                                              savedName: sq.name
                                            })
                                          }
                                          onContextMenu={(e) => {
                                            e.preventDefault()
                                            setTreeMenu({
                                              x: e.clientX,
                                              y: e.clientY,
                                              items: [
                                                {
                                                  label: '打开查询',
                                                  onClick: () =>
                                                    openNewQueryTab({
                                                      sql: sq.sql,
                                                      savedQueryId: sq.id,
                                                      savedName: sq.name
                                                    })
                                                },
                                                {
                                                  label: '重命名…',
                                                  onClick: () => void handleRenameSavedQuery(sq)
                                                },
                                                {
                                                  label: '删除查询',
                                                  danger: true,
                                                  onClick: () => void handleDeleteSavedQuery(sq)
                                                }
                                              ]
                                            })
                                          }}
                                        >
                                          <Icon name="query" className="ico" />
                                          <span className="ellipsis">{sq.name}</span>
                                        </button>
                                      ))}

                                    {/* 备份 */}
                                    <button
                                      className="node category"
                                      onClick={() =>
                                        ensureSingletonTab({
                                          id: 'backup',
                                          kind: 'backup',
                                          title: '备份',
                                          icon: 'backup'
                                        })
                                      }
                                    >
                                      <span style={{ width: 12, flex: 'none' }} />
                                      <Icon name="backup" className="ico" />
                                      <span>备份</span>
                                    </button>
                                  </>
                                )}
                              </div>
                            )
                          })}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
            <Search style="filter" label="搜索" value={treeFilter} change={setTreeFilter} />
          </aside>
        )}

        <section className="center">
          <nav role="tablist" className="tabs">
            {tabs.map((t) => (
              <div
                key={t.id}
                role="tab"
                tabIndex={0}
                aria-selected={t.id === activeTabId}
                className={'tab' + (t.id === activeTabId ? ' active' : '')}
                onClick={() => setActiveTabId(t.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') setActiveTabId(t.id)
                }}
              >
                <Icon name={t.icon} />
                <span className="ellipsis">
                  {t.title}
                  {t.kind === 'query' && t.dirty ? ' *' : ''}
                </span>
                {t.id !== 'objects' && t.id !== 'history' && (
                  <button
                    className="x"
                    aria-label={`关闭 ${t.title}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      closeTab(t.id)
                    }}
                  >
                    <Icon name="x" />
                  </button>
                )}
              </div>
            ))}
          </nav>

          {error && (
            <div className="error-bar" role="alert">
              {error}
              <button onClick={() => setError('')}>关闭</button>
            </div>
          )}

          {activeTabId === 'objects' && (
            <Objects
              connection={connection}
              database={database}
              kind={objectKind}
              setKind={setObjectKind}
              tables={tables}
              objects={objects}
              savedQueries={scopedSavedQueries}
              selectedName={selectedName}
              select={setSelectedName}
              openTable={(name) => openTableTab(name)}
              designTable={(name) => openDesignTab(name)}
              duplicateTable={duplicateTable}
              truncateTable={truncateTable}
              dropObject={dropObject}
              openSavedQuery={(q) =>
                openNewQueryTab({ sql: q.sql, savedQueryId: q.id, savedName: q.name })
              }
              deleteSavedQuery={(q) => void handleDeleteSavedQuery(q)}
              renameSavedQuery={(q) => void handleRenameSavedQuery(q)}
              openExport={(tbl, mode) =>
                setExportModal({
                  mode: mode ?? (tbl ? 'table' : 'database'),
                  database,
                  table: tbl
                })
              }
              openImport={(tbl) => setImportModal({ database, table: tbl })}
              refresh={() => refresh((n) => n + 1)}
              createConnection={() => setConnectModal({ open: true })}
              openConnection={(c) => void openConnection(c)}
              closeConnection={(c) => void closeConnection(c)}
              editConnection={(c) => setConnectModal({ open: true, editing: c })}
              openQuery={(sql) => openNewQueryTab(sql ? { sql } : undefined)}
              search={search}
              filter={setSearch}
            />
          )}

          {tabs
            .filter((t): t is Extract<WorkspaceTab, { kind: 'query' }> => t.kind === 'query')
            .map((qt) => (
              <Query
                key={qt.id}
                active={activeTabId === qt.id}
                initialSql={qt.initialSql}
                savedQueryId={qt.savedQueryId}
                savedName={qt.savedName}
                connection={connection}
                connections={connections}
                databases={databases}
                currentDb={currentDb}
                schema={schema}
                switchTo={switchTo}
                completed={completed}
                onSaved={(saved) => {
                  setTabs((prev) =>
                    prev.map((tab) =>
                      tab.kind === 'query' && tab.id === qt.id
                        ? {
                            ...tab,
                            title: saved.name,
                            savedQueryId: saved.id,
                            savedName: saved.name,
                            dirty: false
                          }
                        : tab
                    )
                  )
                  loadSavedQueries()
                }}
                onDirtyChange={(dirty) => {
                  setTabs((prev) =>
                    prev.map((tab) =>
                      tab.kind === 'query' && tab.id === qt.id ? { ...tab, dirty } : tab
                    )
                  )
                }}
                onExportResult={(columns, rows) =>
                  setExportModal({ mode: 'result', columns, rows })
                }
                onChartResult={(columns, rows) => openChart(qt.title, columns, rows)}
                onNotice={notify}
              />
            ))}

          {activeTab.kind === 'data' && (
            <DataGrid
              key={activeTab.id}
              connectionId={activeTab.connectionId}
              database={activeTab.database}
              table={activeTab.table}
              onExport={(filters, sort) =>
                setExportModal({
                  mode: 'table',
                  database: activeTab.database,
                  table: activeTab.table,
                  filters,
                  sort
                })
              }
              onImport={() =>
                setImportModal({ database: activeTab.database, table: activeTab.table })
              }
              onChart={(columns, rows) =>
                openChart(`${activeTab.database}.${activeTab.table}`, columns, rows)
              }
              onActivity={(msg) => setLast(msg)}
            />
          )}

          {activeTab.kind === 'design' && (
            <TableDesigner
              key={activeTab.id}
              connectionId={activeTab.connectionId}
              database={activeTab.database}
              table={activeTab.table}
              onSaved={(newName) => {
                notify(`表「${newName}」结构已保存`)
                refresh((n) => n + 1)
                closeTab(activeTab.id)
                setSelectedName(newName)
                setActiveTabId('objects')
              }}
              onClose={() => closeTab(activeTab.id)}
            />
          )}

          {activeTabId === 'history' && (
            <History
              connections={connections}
              onOpenInQuery={(sql) => openNewQueryTab({ sql })}
              onCopy={copyText}
            />
          )}

          {activeTabId === 'backup' && (
            <BackupPane connection={connection} database={database} onNotice={notify} />
          )}

          {activeTabId === 'autorun' && (
            <AutoRunPane
              connections={connections}
              currentConnection={connection}
              currentDb={database}
              onNotice={notify}
            />
          )}

          {activeTabId === 'model' && (
            <ErModelPane connection={connection} database={database} onNotice={notify} />
          )}

          {activeTabId === 'chart' && <ChartPane source={chartSource} />}

          <footer className="status">
            <span className="ellipsis">
              {connection
                ? connection.name +
                  (connection.connected
                    ? ' › ' +
                      ((activeTab.kind === 'query' ? currentDb : database) || '未选库') +
                      ' › ' +
                      activeTab.title
                    : ' · 未连接')
                : '未连接'}
            </span>
            <button className="link" title="打开历史日志" onClick={() => setActiveTabId('history')}>
              {last}
            </button>
            <div className="r">
              <span>
                {connection?.connected
                  ? database
                    ? `${tables.length} 个表`
                    : `${databases.length} 个数据库`
                  : '未打开'}
              </span>
              <span>UTF-8</span>
              <span>MySQL</span>
            </div>
          </footer>
        </section>

        {inspector && (activeTabId === 'objects' || activeTab.kind === 'data') && connection && (
          <Inspector
            connection={connection}
            database={activeTab.kind === 'data' ? activeTab.database : database}
            kind={
              activeTab.kind === 'data'
                ? 'table'
                : objectKind === 'savedQuery'
                  ? 'table'
                  : objectKind
            }
            selectedName={activeTab.kind === 'data' ? activeTab.table : selectedName}
            onCopy={copyText}
            onOpenConnection={(c) => void openConnection(c)}
            onCloseConnection={(c) => void closeConnection(c)}
            onEditConnection={(c) => setConnectModal({ open: true, editing: c })}
          />
        )}
      </main>

      {connectModal.open && (
        <Connect
          locked={connectModal.locked}
          editing={connectModal.editing}
          groups={groups}
          cancel={() => setConnectModal({ open: false })}
          save={(c) => {
            setConnections((prev) =>
              connectModal.locked || connectModal.editing
                ? prev.map((item) => (item.id === c.id ? c : item))
                : [...prev, c]
            )
            setConnectModal({ open: false })
            setConnection(c)
            if (c.connected) {
              setBrowse(undefined)
              setCurrentDb(undefined)
              setExpanded(true)
              refresh((n) => n + 1)
            }
            setActiveTabId('objects')
            notify(connectModal.editing ? `已更新连接「${c.name}」` : `已连接「${c.name}」`)
          }}
        />
      )}

      {exportModal && (
        <ExportModal
          mode={exportModal.mode}
          connectionId={connection?.id}
          database={exportModal.database ?? database}
          table={exportModal.table}
          filters={exportModal.filters}
          sort={exportModal.sort}
          columns={exportModal.columns}
          rows={exportModal.rows}
          close={() => setExportModal(undefined)}
          done={(msg) => {
            setExportModal(undefined)
            notify(msg)
          }}
        />
      )}

      {importModal && connection && (
        <ImportModal
          connectionId={connection.id}
          database={importModal.database}
          tables={tables.map((t) => t.name)}
          defaultTable={importModal.table}
          close={() => setImportModal(undefined)}
          done={(msg) => {
            setImportModal(undefined)
            notify(msg)
            refresh((n) => n + 1)
          }}
        />
      )}

      {treeMenu && (
        <ContextMenu
          x={treeMenu.x}
          y={treeMenu.y}
          items={treeMenu.items}
          close={() => setTreeMenu(undefined)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
