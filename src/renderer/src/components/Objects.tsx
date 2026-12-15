import { useState } from 'react'
import type { Connection, ObjectItem, ObjectKind, SavedQuery, TableInfo } from '../../../shared/api'
import { ContextMenu, Icon, Search, type MenuItem } from './Common'
import { formatBytes } from '../utils'

export type BrowseKind = ObjectKind | 'savedQuery'

const KIND_LABELS: Record<BrowseKind, { label: string; icon: string }> = {
  table: { label: '表', icon: 'table' },
  view: { label: '视图', icon: 'view' },
  function: { label: '函数', icon: 'fx' },
  procedure: { label: '存储过程', icon: 'fx' },
  trigger: { label: '触发器', icon: 'more' },
  event: { label: '事件', icon: 'clock' },
  user: { label: '用户', icon: 'user' },
  savedQuery: { label: '查询', icon: 'query' }
}

interface Props {
  connection?: Connection
  database: string
  kind: BrowseKind
  setKind: (kind: BrowseKind) => void
  tables: TableInfo[]
  objects: ObjectItem[]
  savedQueries: SavedQuery[]
  selectedName: string
  select: (name: string) => void
  openTable: (name: string) => void
  designTable: (name?: string) => void
  duplicateTable: (name: string) => void
  truncateTable: (name: string) => void
  dropObject: (kind: ObjectKind, name: string) => void
  openSavedQuery: (q: SavedQuery) => void
  deleteSavedQuery: (q: SavedQuery) => void
  renameSavedQuery: (q: SavedQuery) => void
  openExport: (table?: string, mode?: 'table' | 'database') => void
  openImport: (table?: string) => void
  refresh: () => void
  createConnection: () => void
  openConnection: (c: Connection) => void
  closeConnection: (c: Connection) => void
  editConnection: (c: Connection) => void
  openQuery: (sql?: string) => void
  search: string
  filter: (value: string) => void
}

export default function Objects({
  connection,
  database,
  kind,
  setKind,
  tables,
  objects,
  savedQueries,
  selectedName,
  select,
  openTable,
  designTable,
  duplicateTable,
  truncateTable,
  dropObject,
  openSavedQuery,
  deleteSavedQuery,
  renameSavedQuery,
  openExport,
  openImport,
  refresh,
  createConnection,
  openConnection,
  closeConnection,
  editConnection,
  openQuery,
  search,
  filter
}: Props): React.JSX.Element {
  const [viewMode, setViewMode] = useState<'list' | 'detail' | 'tiles'>('detail')
  const [ctx, setCtx] = useState<{ x: number; y: number; name: string; saved?: SavedQuery }>()

  const isTable = kind === 'table'
  const isSavedQuery = kind === 'savedQuery'
  const queryText = search.trim().toLowerCase()
  const filteredTables = tables.filter(
    (t) => t.name.toLowerCase().includes(queryText) || t.comment.toLowerCase().includes(queryText)
  )
  const filteredObjects = objects.filter(
    (o) => o.name.toLowerCase().includes(queryText) || o.comment.toLowerCase().includes(queryText)
  )
  const filteredQueries = savedQueries.filter(
    (q) => q.name.toLowerCase().includes(queryText) || q.sql.toLowerCase().includes(queryText)
  )
  const selectedTable = filteredTables.find((t) => t.name === selectedName) ?? filteredTables[0]
  const selectedObj = filteredObjects.find((o) => o.name === selectedName) ?? filteredObjects[0]
  const selectedQuery = filteredQueries.find((q) => q.name === selectedName) ?? filteredQueries[0]
  const activeName = isTable
    ? selectedTable?.name
    : isSavedQuery
      ? selectedQuery?.name
      : selectedObj?.name

  function openMenu(e: React.MouseEvent, name: string, saved?: SavedQuery): void {
    e.preventDefault()
    select(name)
    setCtx({ x: e.clientX, y: e.clientY, name, saved })
  }

  function menuItems(name: string, saved?: SavedQuery): MenuItem[] {
    if (isSavedQuery && saved) {
      return [
        { label: '打开查询', shortcut: '↩', onClick: () => openSavedQuery(saved) },
        { label: '新建查询', onClick: () => openQuery() },
        { separator: true },
        { label: '重命名…', onClick: () => renameSavedQuery(saved) },
        { label: '删除查询', danger: true, onClick: () => deleteSavedQuery(saved) }
      ]
    }
    if (isTable) {
      return [
        { label: '打开表', shortcut: '↩', onClick: () => openTable(name) },
        { label: '设计表', shortcut: '⌘D', onClick: () => designTable(name) },
        { label: '新建表', onClick: () => designTable(undefined) },
        { separator: true },
        { label: '复制表结构', onClick: () => duplicateTable(name) },
        { label: '转储 SQL 文件…', onClick: () => openExport(name, 'table') },
        { label: '导入向导…', onClick: () => openImport(name) },
        { label: '导出向导…', onClick: () => openExport(name, 'table') },
        { separator: true },
        { label: '清空表 (TRUNCATE)', danger: true, onClick: () => truncateTable(name) },
        { label: '删除表…', danger: true, onClick: () => dropObject('table', name) },
        { separator: true },
        { label: '刷新', shortcut: '⌘R', onClick: refresh }
      ]
    }
    if (kind === 'view') {
      return [
        { label: '打开视图数据', onClick: () => openTable(name) },
        {
          label: '在查询编辑器中查看 DDL',
          onClick: async () => {
            if (!connection) return
            const ddl = await window.navidog.objectDdl(connection.id, 'view', name, database)
            openQuery(ddl)
          }
        },
        { separator: true },
        { label: '删除视图…', danger: true, onClick: () => dropObject('view', name) },
        { separator: true },
        { label: '刷新', onClick: refresh }
      ]
    }
    const objKind = kind as ObjectKind
    return [
      {
        label: '查看定义 / 授权',
        onClick: async () => {
          if (!connection) return
          const ddl = await window.navidog.objectDdl(connection.id, objKind, name, database)
          openQuery(ddl)
        }
      },
      ...(objKind !== 'user'
        ? [
            { separator: true } as MenuItem,
            {
              label: `删除${KIND_LABELS[objKind].label}…`,
              danger: true,
              onClick: () => dropObject(objKind, name)
            }
          ]
        : []),
      { separator: true },
      { label: '刷新', onClick: refresh }
    ]
  }

  return (
    <div className="pane active">
      <div className="subbar">
        {isSavedQuery ? (
          <>
            <button
              className="sb-btn primary"
              disabled={!selectedQuery}
              onClick={() => selectedQuery && openSavedQuery(selectedQuery)}
            >
              <Icon name="open" />
              打开查询
            </button>
            <button className="sb-btn" onClick={() => openQuery()}>
              <Icon name="plus" />
              新建查询
            </button>
            <button
              className="sb-btn"
              disabled={!selectedQuery}
              onClick={() => selectedQuery && renameSavedQuery(selectedQuery)}
            >
              <Icon name="design" />
              重命名
            </button>
            <button
              className="sb-btn"
              disabled={!selectedQuery}
              onClick={() => selectedQuery && deleteSavedQuery(selectedQuery)}
            >
              <Icon name="trash" />
              删除查询
            </button>
          </>
        ) : isTable ? (
          <>
            <button
              className="sb-btn primary"
              disabled={!activeName}
              onClick={() => activeName && openTable(activeName)}
            >
              <Icon name="open" />
              打开表
            </button>
            <button
              className="sb-btn"
              disabled={!activeName}
              onClick={() => activeName && designTable(activeName)}
            >
              <Icon name="design" />
              设计表
            </button>
            <button
              className="sb-btn"
              disabled={!connection?.connected || !database}
              onClick={() => designTable(undefined)}
            >
              <Icon name="plus" />
              新建表
            </button>
            <button
              className="sb-btn"
              disabled={!activeName}
              onClick={() => activeName && dropObject('table', activeName)}
            >
              <Icon name="trash" />
              删除表
            </button>
            <button
              className="sb-btn"
              disabled={!connection?.connected || !database}
              onClick={() => openImport(activeName)}
            >
              <Icon name="import" />
              导入
            </button>
            <button
              className="sb-btn"
              disabled={!connection?.connected || !database}
              onClick={() => openExport(activeName, activeName ? 'table' : 'database')}
            >
              <Icon name="export" />
              导出
            </button>
          </>
        ) : (
          <>
            <select
              aria-label="对象类型"
              className="dbsel"
              style={{ marginLeft: 0 }}
              value={kind}
              onChange={(e) => setKind(e.target.value as BrowseKind)}
            >
              {(Object.keys(KIND_LABELS) as BrowseKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k].label}
                </option>
              ))}
            </select>
            {kind === 'view' && (
              <button
                className="sb-btn primary"
                disabled={!activeName}
                onClick={() => activeName && openTable(activeName)}
              >
                <Icon name="open" />
                打开视图
              </button>
            )}
            <button
              className="sb-btn"
              disabled={!connection?.connected}
              onClick={() => {
                const templates: Record<ObjectKind, string> = {
                  table: '',
                  view: `CREATE VIEW \`${database || 'db'}\`.\`new_view\` AS\nSELECT 1 AS col;`,
                  function: `DELIMITER $$\nCREATE FUNCTION \`new_func\`(x INT) RETURNS INT DETERMINISTIC\nBEGIN\n  RETURN x + 1;\nEND$$\nDELIMITER ;`,
                  procedure: `DELIMITER $$\nCREATE PROCEDURE \`new_proc\`()\nBEGIN\n  SELECT NOW();\nEND$$\nDELIMITER ;`,
                  trigger: `DELIMITER $$\nCREATE TRIGGER \`new_trigger\` AFTER INSERT ON \`table_name\` FOR EACH ROW\nBEGIN\n  -- trigger body\nEND$$\nDELIMITER ;`,
                  event: `CREATE EVENT \`new_event\`\nON SCHEDULE EVERY 1 HOUR\nDO\n  SELECT 1;`,
                  user: `CREATE USER 'app_user'@'%' IDENTIFIED BY 'strong_password';\nGRANT SELECT, INSERT, UPDATE ON \`${database || '*'}\`.* TO 'app_user'@'%';`
                }
                openQuery(templates[kind as ObjectKind])
              }}
            >
              <Icon name="plus" />
              新建{KIND_LABELS[kind].label}
            </button>
            {kind !== 'user' && (
              <button
                className="sb-btn"
                disabled={!activeName}
                onClick={() => activeName && dropObject(kind as ObjectKind, activeName)}
              >
                <Icon name="trash" />
                删除
              </button>
            )}
          </>
        )}
        <button className="sb-btn" disabled={!connection?.connected} onClick={refresh}>
          <Icon name="refresh" />
          刷新
        </button>

        {connection && (
          <>
            <div className="tb-sep" />
            {connection.connected ? (
              <button
                className="sb-btn"
                title="关闭当前连接"
                onClick={() => closeConnection(connection)}
              >
                <Icon name="stop" />
                关闭连接
              </button>
            ) : (
              <button
                className="sb-btn primary"
                title="打开当前连接"
                onClick={() => openConnection(connection)}
              >
                <Icon name="play" />
                打开连接
              </button>
            )}
            <button
              className="sb-btn"
              title="编辑连接配置"
              onClick={() => editConnection(connection)}
            >
              <Icon name="design" />
              编辑连接
            </button>
          </>
        )}

        <div className="seg">
          <button
            aria-label="列表"
            title="简洁列表"
            className={viewMode === 'list' ? 'on' : ''}
            onClick={() => setViewMode('list')}
          >
            <Icon name="list" />
          </button>
          <button
            aria-label="详细信息"
            title="详细信息"
            className={viewMode === 'detail' ? 'on' : ''}
            onClick={() => setViewMode('detail')}
          >
            <Icon name="detail" />
          </button>
          <button
            aria-label="图标"
            title="图标"
            className={viewMode === 'tiles' ? 'on' : ''}
            onClick={() => setViewMode('tiles')}
          >
            <Icon name="grid4" />
          </button>
        </div>
        <Search label={`筛选${KIND_LABELS[kind].label}`} value={search} change={filter} />
      </div>

      {isSavedQuery ? (
        !filteredQueries.length ? (
          <div className="empty">
            <Icon name="query" />
            <strong>暂无已保存的查询</strong>
            在查询编辑器中按 {window.navidog.isMac ? '⌘S' : 'Ctrl+S'} 即可将常用 SQL 保存到此处。
            <button className="btn blue" onClick={() => openQuery()}>
              新建查询
            </button>
          </div>
        ) : (
          <div className="gridwrap">
            <table>
              <thead>
                <tr>
                  <th>查询名称</th>
                  <th>所属库</th>
                  <th>SQL 预览</th>
                  <th>修改日期</th>
                </tr>
              </thead>
              <tbody>
                {filteredQueries.map((q) => (
                  <tr
                    key={q.id}
                    className={selectedQuery?.id === q.id ? 'sel' : ''}
                    onClick={() => select(q.name)}
                    onDoubleClick={() => openSavedQuery(q)}
                    onContextMenu={(e) => openMenu(e, q.name, q)}
                  >
                    <td>
                      <span className="obj-ico">
                        <Icon name="query" />
                        {q.name}
                      </span>
                    </td>
                    <td>{q.database || '通用'}</td>
                    <td className="sqlcell">{q.sql.replace(/\s+/g, ' ').slice(0, 120)}</td>
                    <td className="mono">{q.updatedAt}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : !connection ? (
        <div className="empty">
          <Icon name="db" />
          <strong>新建 MySQL 数据库连接</strong>
          支持直连、SSL/TLS 证书校验与 SSH 跳板机隧道。
          <button className="btn blue" onClick={createConnection}>
            新建连接
          </button>
        </div>
      ) : !connection.connected ? (
        <div className="empty">
          <Icon name="plug" />
          <strong>{connection.name}（未连接）</strong>
          {connection.mysql.user}@{connection.mysql.host}:{connection.mysql.port}
          <div className="row2">
            <button className="btn blue" onClick={() => openConnection(connection)}>
              打开连接
            </button>
            <button className="btn" onClick={() => editConnection(connection)}>
              编辑连接
            </button>
          </div>
        </div>
      ) : !database && kind !== 'user' ? (
        <div className="empty">
          <Icon name="db" />
          请从左侧边栏选择一个数据库
        </div>
      ) : isTable ? (
        !filteredTables.length ? (
          <div className="empty">
            <Icon name="table" />
            {tables.length ? '没有匹配的表' : '数据库中暂无表'}
            {!tables.length && (
              <div className="row2">
                <button className="btn blue" onClick={() => designTable(undefined)}>
                  新建表
                </button>
                <button className="btn" onClick={() => openQuery()}>
                  打开查询编辑器
                </button>
              </div>
            )}
          </div>
        ) : viewMode === 'tiles' ? (
          <div className="tiles" style={{ display: 'flex' }}>
            {filteredTables.map((t) => (
              <button
                key={t.name}
                className={'tile' + (selectedTable?.name === t.name ? ' sel' : '')}
                onClick={() => select(t.name)}
                onDoubleClick={() => openTable(t.name)}
                onContextMenu={(e) => openMenu(e, t.name)}
              >
                <Icon name="table" />
                <span className="ellipsis">{t.name}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="gridwrap">
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                  {viewMode === 'detail' && (
                    <>
                      <th>行</th>
                      <th>数据长度</th>
                      <th>引擎</th>
                      <th>创建日期</th>
                      <th>修改日期</th>
                      <th>排序规则</th>
                      <th>注释</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {filteredTables.map((t) => (
                  <tr
                    key={t.name}
                    className={selectedTable?.name === t.name ? 'sel' : ''}
                    onClick={() => select(t.name)}
                    onDoubleClick={() => openTable(t.name)}
                    onContextMenu={(e) => openMenu(e, t.name)}
                  >
                    <td>
                      <span className="obj-ico">
                        <Icon name="table" />
                        {t.name}
                      </span>
                    </td>
                    {viewMode === 'detail' && (
                      <>
                        <td className="num">{t.rows.toLocaleString()}</td>
                        <td className="num">{formatBytes(t.dataLength)}</td>
                        <td>{t.engine}</td>
                        <td className="mono">{t.createTime}</td>
                        <td className="mono">{t.updateTime}</td>
                        <td className="mono">{t.collation}</td>
                        <td>{t.comment}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : !filteredObjects.length ? (
        <div className="empty">
          <Icon name={KIND_LABELS[kind].icon} />
          暂无{KIND_LABELS[kind].label}
        </div>
      ) : viewMode === 'tiles' ? (
        <div className="tiles" style={{ display: 'flex' }}>
          {filteredObjects.map((o) => (
            <button
              key={o.name}
              className={'tile' + (selectedObj?.name === o.name ? ' sel' : '')}
              onClick={() => select(o.name)}
              onDoubleClick={() => kind === 'view' && openTable(o.name)}
              onContextMenu={(e) => openMenu(e, o.name)}
            >
              <Icon name={KIND_LABELS[kind].icon} />
              <span className="ellipsis">{o.name}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="gridwrap">
          <table>
            <thead>
              <tr>
                <th>名称</th>
                {viewMode === 'detail' && (
                  <>
                    <th>详情</th>
                    <th>创建日期</th>
                    <th>说明</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {filteredObjects.map((o) => (
                <tr
                  key={o.name}
                  className={selectedObj?.name === o.name ? 'sel' : ''}
                  onClick={() => select(o.name)}
                  onDoubleClick={() => kind === 'view' && openTable(o.name)}
                  onContextMenu={(e) => openMenu(e, o.name)}
                >
                  <td>
                    <span className="obj-ico">
                      <Icon name={KIND_LABELS[kind].icon} />
                      {o.name}
                    </span>
                  </td>
                  {viewMode === 'detail' && (
                    <>
                      <td className="mono">{o.extra}</td>
                      <td className="mono">{o.created}</td>
                      <td>{o.comment}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          items={menuItems(ctx.name, ctx.saved)}
          close={() => setCtx(undefined)}
        />
      )}
    </div>
  )
}
