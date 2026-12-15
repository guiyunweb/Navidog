import { useEffect, useRef, useState } from 'react'
import type { Connection, QueryResult, TableInfo } from '../../shared/api'
import { Icon, Search } from './components/Common'
import Connect from './components/Connect'
import History from './components/History'
import Objects from './components/Objects'
import Query from './components/Query'

const tabs = { 对象: 'table', 查询: 'query', 历史日志: 'history' } as const
type Tab = keyof typeof tabs
const api = window.navidog

export default function App(): React.JSX.Element {
  const [tab, show] = useState<Tab>('对象')
  const [side, setSide] = useState(true)
  const [inspector, inspect] = useState(true)
  const [modal, setModal] = useState(false)
  const [locked, setLocked] = useState<Connection>()
  const [databases, setDatabases] = useState<string[]>([])
  const [currentDb, setCurrentDb] = useState<string>()
  const [browse, setBrowse] = useState<string>()
  const database = browse ?? currentDb ?? ''
  const [connections, setConnections] = useState<Connection[]>([])
  const [connection, setConnection] = useState<Connection>()
  const [tables, setTables] = useState<TableInfo[]>([])
  const [selectedName, select] = useState('')
  const [preview, setPreview] = useState<QueryResult>()
  const [expanded, expand] = useState(true)
  const [search, filter] = useState('')
  const [treeFilter, setTreeFilter] = useState('')
  const [error, setError] = useState('')
  const [last, setLast] = useState('')
  const [revision, refresh] = useState(0)
  const engine = connection?.mysql ? 'MySQL' : 'SQLite'
  const selected = tables.find((t) => t.name === selectedName) ?? tables[0]
  const request = useRef(0)

  useEffect(() => {
    let active = true
    api
      .connections()
      .then((items) => {
        if (!active) return
        setConnections(items)
        const first = items.find((c) => !c.needsPassword)
        setConnection(first)
        setCurrentDb(first?.mysql ? undefined : 'main')
      })
      .catch((e) => setError(String(e)))
    return () => {
      active = false
    }
  }, [])
  useEffect(() => {
    if (!connection) return
    let active = true
    // A slow tree refresh must not keep showing the previous query target.
    api
      .currentDatabase(connection.id)
      .then((current) => {
        if (active) setCurrentDb(current)
      })
      .catch((e) => {
        if (active) setError(String(e))
      })
    api
      .listDatabases(connection.id)
      .then((names) => {
        if (active) setDatabases(connection.mysql ? names : ['main'])
      })
      .catch((e) => {
        if (active) setError(String(e))
      })
    return () => {
      active = false
    }
  }, [connection, revision])

  useEffect(() => {
    if (!connection || !database) return
    let active = true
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
    return () => {
      active = false
    }
  }, [connection, revision, database])

  function back(): void {
    request.current++
    setPreview(undefined)
  }
  function switchTo(c: Connection): void {
    if (c.needsPassword) {
      setLocked(c)
      setModal(true)
      return
    }
    back()
    setError('')
    if (connection !== c) {
      setTables([])
      select('')
      filter('')
      setDatabases([])
      setBrowse(undefined)
      setCurrentDb(c.mysql ? undefined : 'main')
      setConnection(c)
    } else refresh((n) => n + 1)
    expand(true)
  }

  async function open(t: TableInfo): Promise<void> {
    if (!connection) return
    const seq = ++request.current
    show('对象')
    setPreview(undefined)
    select(t.name)
    try {
      const result = await api.openTable(connection.id, t.name, database)
      if (seq === request.current) {
        setPreview(result)
        setLast('打开表 · ' + t.name)
        setError('')
      }
    } catch (e) {
      if (seq === request.current) {
        // Do not keep showing the previous table's rows under the new table's title.
        setPreview(undefined)
        setError(String(e))
      }
    }
  }
  function completed(id: number, sql: string): void {
    setLast(sql)
    if (id === connection?.id) {
      back()
      if (connection.mysql) {
        setCurrentDb(undefined)
        if (!browse) setTables([])
      }
      refresh((n) => n + 1)
    }
  }
  function objects(): void {
    show('对象')
    back()
  }
  const visible = (name: string): boolean => name.toLowerCase().includes(treeFilter.toLowerCase())

  return (
    <div className="win">
      <header role="toolbar" className={'toolbar' + (api.isMac ? ' mac' : '')}>
        <button
          aria-label="边栏"
          className={'icon-btn' + (side ? ' on' : '')}
          onClick={() => setSide(!side)}
        >
          <Icon name="sidebar" />
        </button>
        <div className="tb-sep" />
        <button className="tb-btn" onClick={() => setModal(true)}>
          <Icon name="plug" />
          <span>连接</span>
        </button>
        <button className="tb-btn" onClick={() => show('查询')}>
          <Icon name="query" />
          <span>查询</span>
        </button>
        <div className="tb-sep" />
        <button className="tb-btn" onClick={objects}>
          <Icon name="table" />
          <span>表</span>
        </button>
        <button className="tb-btn" onClick={() => show('历史日志')}>
          <Icon name="history" />
          <span>历史日志</span>
        </button>
        <div className="tb-spacer" />
        <Search
          style="search"
          label="搜索对象"
          value={search}
          change={(value) => {
            objects()
            filter(value)
          }}
        />
        <button
          aria-label="信息面板"
          className={'icon-btn' + (inspector ? ' on' : '')}
          onClick={() => inspect(!inspector)}
        >
          <Icon name="inspector" />
        </button>
      </header>
      <main className="main">
        {side && (
          <aside className="side">
            <div className="side-h">连接</div>
            <div className="tree">
              {connections.map((c) => {
                const current = c.id === connection?.id
                const isOpen = current && expanded
                if (!visible(c.name) && !isOpen) return null
                return (
                  <div key={c.id}>
                    <button
                      className={`node ${isOpen ? 'open' : ''} ${current && !preview ? 'sel' : ''}`}
                      title={
                        c.mysql ? c.mysql.user + '@' + c.mysql.host + ':' + c.mysql.port : c.path
                      }
                      aria-expanded={isOpen}
                      onClick={() => {
                        objects()
                        if (isOpen) expand(false)
                        else switchTo(c)
                      }}
                    >
                      <Icon name="chev" className="chev" />
                      <span className="badge">{c.mysql ? 'My' : 'Lt'}</span>
                      <span className="ellipsis">{c.name}</span>
                      {current && !error && <span className="dot" />}
                    </button>
                    {isOpen &&
                      databases.map((db) => {
                        const openDb = database === db
                        if (!visible(db) && !visible(c.name) && !openDb) return null
                        return (
                          <div key={db}>
                            <button
                              className={'node database' + (openDb ? ' open' : '')}
                              aria-expanded={openDb}
                              onClick={() => {
                                objects()
                                setBrowse(openDb ? '' : db)
                                setTables([])
                                select('')
                                filter('')
                                setError('')
                              }}
                            >
                              <Icon name="chev" className="chev" />
                              <Icon name="db" className="ico" />
                              <span className="ellipsis">{db}</span>
                            </button>
                            {openDb &&
                              tables
                                .filter((t) => visible(t.name) || visible(c.name) || visible(db))
                                .map((t) => (
                                  <button
                                    key={t.name}
                                    className={
                                      'node child' + (preview && selected === t ? ' sel' : '')
                                    }
                                    onClick={() => open(t)}
                                  >
                                    <Icon className="ico" name="table" />
                                    <span className="ellipsis">{t.name}</span>
                                  </button>
                                ))}
                          </div>
                        )
                      })}
                  </div>
                )
              })}
              <button className="sb-btn" onClick={() => setModal(true)}>
                <Icon name="plus" />
                新建连接
              </button>
            </div>
            <Search style="filter" label="筛选" value={treeFilter} change={setTreeFilter} />
          </aside>
        )}
        <section className="center">
          <nav role="tablist" className="tabs">
            {(Object.keys(tabs) as Tab[]).map((name) => (
              <button
                key={name}
                role="tab"
                aria-selected={name === tab}
                className={'tab' + (name === tab ? ' active' : '')}
                onClick={() => show(name)}
              >
                <Icon name={tabs[name]} />
                {name}
              </button>
            ))}
          </nav>
          {error && (
            <div className="error-bar" role="alert">
              {error}
              <button onClick={() => setError('')}>关闭</button>
            </div>
          )}
          {tab === '对象' && (
            <Objects
              {...{
                connection,
                database,
                tables,
                selected,
                select,
                open,
                preview,
                back,
                search,
                filter
              }}
              refresh={() => refresh((n) => n + 1)}
              create={() => setModal(true)}
              query={() => show('查询')}
            />
          )}
          <Query
            active={tab === '查询'}
            {...{ connection, connections, switchTo, completed, databases, currentDb }}
          />
          {tab === '历史日志' && <History connections={connections} />}
          <footer className="status">
            <span className="ellipsis">
              {connection
                ? connection.name +
                  ' › ' +
                  ((tab === '查询' ? currentDb : database) || '未选库') +
                  ' › ' +
                  (preview && tab === '对象' ? selected?.name : tab)
                : '未连接'}
            </span>
            <button className="link" title="打开历史日志" onClick={() => show('历史日志')}>
              {last}
            </button>
            <div className="r">
              <span>{tables.length} 张表</span>
              <span>UTF-8</span>
              <span>{engine}</span>
            </div>
          </footer>
        </section>
        {inspector && tab === '对象' && connection && (
          <aside className="insp">
            <div className="insp-body">
              <div className="insp-title">
                <Icon name={selected ? 'table' : 'db'} />
                {selected?.name ?? connection.name}
              </div>
              <div className="insp-sub">
                {connection.mysql
                  ? connection.mysql.user +
                    '@' +
                    connection.mysql.host +
                    ':' +
                    connection.mysql.port
                  : connection.path}
              </div>
              <dl className="kv">
                <dt>连接</dt>
                <dd>{connection.name}</dd>
                <dt>数据库</dt>
                <dd>{database || '未选库'}</dd>
                <dt>引擎</dt>
                <dd>{engine}</dd>
              </dl>
              {selected?.ddl && (
                <>
                  <h4>建表 SQL</h4>
                  <pre className="ddl">{selected.ddl}</pre>
                </>
              )}
            </div>
          </aside>
        )}
      </main>
      {modal && (
        <Connect
          locked={locked}
          cancel={() => {
            setLocked(undefined)
            setModal(false)
          }}
          save={(c) => {
            setConnections((prev) =>
              locked ? prev.map((item) => (item.id === c.id ? c : item)) : [...prev, c]
            )
            setLocked(undefined)
            switchTo(c)
            setModal(false)
            show('对象')
          }}
        />
      )}
    </div>
  )
}
