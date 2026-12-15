import { useEffect, useState } from 'react'
import type {
  Connection,
  ConnectionRuntimeInfo,
  DatabaseInfo,
  ObjectKind,
  TableDetail
} from '../../../shared/api'
import { Icon } from './Common'
import { formatBytes } from '../utils'

export default function Inspector({
  connection,
  database,
  kind,
  selectedName,
  onCopy,
  onOpenConnection,
  onCloseConnection,
  onEditConnection
}: {
  connection: Connection
  database: string
  kind: ObjectKind
  selectedName: string
  onCopy: (text: string) => void
  onOpenConnection: (c: Connection) => void
  onCloseConnection: (c: Connection) => void
  onEditConnection: (c: Connection) => void
}): React.JSX.Element {
  const [tab, setTab] = useState<'general' | 'ddl' | 'usage'>('general')
  const [detail, setDetail] = useState<TableDetail>()
  const [ddl, setDdl] = useState('')
  const [connInfo, setConnInfo] = useState<ConnectionRuntimeInfo>()
  const [dbInfo, setDbInfo] = useState<DatabaseInfo>()
  const [loading, setLoading] = useState(false)

  // Fetch connection runtime info when connection is selected and connected
  useEffect(() => {
    if (!connection.connected) return
    let active = true
    window.navidog
      .connectionInfo(connection.id)
      .then((info) => active && setConnInfo(info))
      .catch(() => active && setConnInfo(undefined))
    return () => {
      active = false
    }
  }, [connection.id, connection.connected])

  // Fetch database charset/collation when a database is selected
  useEffect(() => {
    if (!connection.connected || !database) return
    let active = true
    window.navidog
      .databaseInfo(connection.id, database)
      .then((info) => active && setDbInfo(info))
      .catch(() => active && setDbInfo(undefined))
    return () => {
      active = false
    }
  }, [connection.id, connection.connected, database])

  // Fetch table/object detail when an object is selected
  useEffect(() => {
    if (!connection.connected || !selectedName || (!database && kind !== 'user')) return
    let active = true
    const req =
      kind === 'table'
        ? window.navidog.tableDetail(connection.id, database, selectedName).then((d) => {
            if (active) {
              setDetail(d)
              setDdl(d.ddl)
            }
          })
        : window.navidog.objectDdl(connection.id, kind, selectedName, database).then((sql) => {
            if (active) {
              setDetail(undefined)
              setDdl(sql)
            }
          })
    req
      .catch(() => {
        if (active) {
          setDetail(undefined)
          setDdl('')
        }
      })
      .finally(() => active && setLoading(false))
    return () => {
      active = false
    }
  }, [connection.id, connection.connected, database, kind, selectedName])

  const shownConnInfo = connection.connected ? connInfo : undefined
  const shownDbInfo = connection.connected && database ? dbInfo : undefined
  const shownDetail = connection.connected && selectedName && kind === 'table' ? detail : undefined
  const shownDdl = connection.connected && selectedName ? ddl : ''

  // Mode 1: Connection selected (no database & no object selected) — matches Navicat screenshot 2
  if (!database && !selectedName) {
    return (
      <aside className="insp">
        <div className="insp-body">
          <div className="insp-hero">
            <div className={'insp-hero-ico' + (connection.connected ? ' on' : '')}>
              <Icon name="plug" />
            </div>
            <div className="insp-hero-meta">
              <div className="insp-hero-name ellipsis" title={connection.name}>
                {connection.name}
              </div>
              <div className="insp-hero-type">
                MySQL · {connection.connected ? '已打开' : '已关闭'}
              </div>
            </div>
          </div>

          <div className="insp-actions">
            {connection.connected ? (
              <button className="btn" onClick={() => onCloseConnection(connection)}>
                关闭连接
              </button>
            ) : (
              <button className="btn blue" onClick={() => onOpenConnection(connection)}>
                打开连接
              </button>
            )}
            <button className="btn" onClick={() => onEditConnection(connection)}>
              编辑连接
            </button>
          </div>

          <dl className="kv insp-kv">
            {shownConnInfo?.version && (
              <>
                <dt>服务器版本</dt>
                <dd>{shownConnInfo.version}</dd>
              </>
            )}
            {shownConnInfo && (
              <>
                <dt>会话</dt>
                <dd>{shownConnInfo.sessions}</dd>
              </>
            )}
            <dt>主机</dt>
            <dd>{connection.mysql.host}</dd>
            <dt>端口</dt>
            <dd>{connection.mysql.port}</dd>
            <dt>用户名</dt>
            <dd>{connection.mysql.user}</dd>
            {connection.mysql.ssh?.enabled && (
              <>
                <dt>SSH 隧道</dt>
                <dd>
                  {connection.mysql.ssh.user}@{connection.mysql.ssh.host}:
                  {connection.mysql.ssh.port}
                </dd>
              </>
            )}
          </dl>
        </div>
      </aside>
    )
  }

  // Mode 2: Database selected (no specific table/object selected) — matches Navicat screenshot 1
  if (database && !selectedName) {
    return (
      <aside className="insp">
        <div className="insp-body">
          <div className="insp-hero">
            <div className={'insp-hero-ico db' + (connection.connected ? ' on' : '')}>
              <Icon name="db" />
            </div>
            <div className="insp-hero-meta">
              <div className="insp-hero-name ellipsis" title={database}>
                {database}
              </div>
              <div className="insp-hero-type">数据库 · {connection.name}</div>
            </div>
          </div>

          <dl className="kv insp-kv">
            <dt>连接</dt>
            <dd>{connection.name}</dd>
            <dt>字符集</dt>
            <dd>{shownDbInfo?.charset || '—'}</dd>
            <dt>排序规则</dt>
            <dd>{shownDbInfo?.collation || '—'}</dd>
          </dl>
        </div>
      </aside>
    )
  }

  // Mode 3: Specific table / view / object selected
  return (
    <aside className="insp">
      <div className="insp-tabs">
        <div className="seg">
          <button className={tab === 'general' ? 'on' : ''} onClick={() => setTab('general')}>
            常规
          </button>
          <button className={tab === 'ddl' ? 'on' : ''} onClick={() => setTab('ddl')}>
            DDL
          </button>
          <button className={tab === 'usage' ? 'on' : ''} onClick={() => setTab('usage')}>
            用法
          </button>
        </div>
      </div>

      <div className="insp-body">
        <div className="insp-title">
          <Icon name={kind === 'table' ? 'table' : 'db'} />
          <span className="ellipsis">{selectedName}</span>
        </div>
        <div className="insp-sub">
          {connection.name} › {database || 'mysql'}
        </div>

        {loading && <div style={{ color: 'var(--text3)', fontSize: 11.5 }}>加载中…</div>}

        {tab === 'general' && (
          <>
            <dl className="kv">
              <dt>连接</dt>
              <dd>{connection.name}</dd>
              <dt>数据库</dt>
              <dd>{database || '未选库'}</dd>
              {shownDetail && (
                <>
                  <dt>引擎</dt>
                  <dd>{shownDetail.info.engine || '—'}</dd>
                  <dt>估算行数</dt>
                  <dd>{shownDetail.info.rows.toLocaleString()}</dd>
                  <dt>数据大小</dt>
                  <dd>{formatBytes(shownDetail.info.dataLength)}</dd>
                  <dt>排序规则</dt>
                  <dd>{shownDetail.info.collation || '—'}</dd>
                  {shownDetail.info.comment && (
                    <>
                      <dt>注释</dt>
                      <dd>{shownDetail.info.comment}</dd>
                    </>
                  )}
                </>
              )}
            </dl>
            {shownDetail && shownDetail.columns.length > 0 && (
              <>
                <h4>列（{shownDetail.columns.length}）</h4>
                <div className="cols">
                  {shownDetail.columns.map((c) => (
                    <div key={c.name} title={c.comment || c.type}>
                      <div className="ellipsis">
                        {c.key === 'PRI' && <span className="pk">PK</span>}
                        {c.name}
                      </div>
                      <span>{c.type}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {tab === 'ddl' && (
          <>
            {shownDdl ? (
              <>
                <div className="row2" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <h4 style={{ margin: 0 }}>定义 SQL</h4>
                  <button className="sb-btn" onClick={() => onCopy(shownDdl)}>
                    <Icon name="copy" />
                    复制
                  </button>
                </div>
                <pre className="ddl">{shownDdl}</pre>
              </>
            ) : (
              <div style={{ color: 'var(--text3)', fontSize: 12 }}>暂无 DDL 信息</div>
            )}
          </>
        )}

        {tab === 'usage' && (
          <>
            {shownDetail ? (
              <>
                <h4>索引（{shownDetail.indexes.length}）</h4>
                {shownDetail.indexes.length ? (
                  <div className="cols">
                    {shownDetail.indexes.map((idx) => (
                      <div key={idx.name}>
                        <div className="ellipsis">
                          {idx.unique && <span className="pk">UQ</span>}
                          {idx.name}
                        </div>
                        <span>{idx.columns.join(', ')}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: 'var(--text3)', fontSize: 12 }}>无索引</div>
                )}

                <h4>外键引用（{shownDetail.foreignKeys.length}）</h4>
                {shownDetail.foreignKeys.length ? (
                  <div className="cols">
                    {shownDetail.foreignKeys.map((fk) => (
                      <div key={fk.name + fk.column}>
                        <div className="ellipsis">{fk.column}</div>
                        <span>
                          → {fk.refTable}.{fk.refColumn}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: 'var(--text3)', fontSize: 12 }}>无外键</div>
                )}

                <h4>被引用（{shownDetail.referencedBy.length}）</h4>
                {shownDetail.referencedBy.length ? (
                  <div className="cols">
                    {shownDetail.referencedBy.map((fk) => (
                      <div key={fk.name + fk.refTable}>
                        <div className="ellipsis">
                          {fk.refTable}.{fk.column}
                        </div>
                        <span>→ {fk.refColumn}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: 'var(--text3)', fontSize: 12 }}>未被其他表引用</div>
                )}

                <h4>触发器（{shownDetail.triggers.length}）</h4>
                {shownDetail.triggers.length ? (
                  <div className="cols">
                    {shownDetail.triggers.map((t) => (
                      <div key={t.name}>
                        <div className="ellipsis">{t.name}</div>
                        <span>{t.extra}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: 'var(--text3)', fontSize: 12 }}>无触发器</div>
                )}
              </>
            ) : (
              <div style={{ color: 'var(--text3)', fontSize: 12 }}>
                选择一张表以查看索引、外键和触发器
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
