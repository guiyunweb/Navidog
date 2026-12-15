import { useState } from 'react'
import type { Connection, ObjectItem, ObjectKind, TableInfo } from '../../../shared/api'
import { ContextMenu, Icon, Search, type MenuItem } from './Common'
import { formatBytes } from '../utils'

const KIND_LABELS: Record<ObjectKind, { label: string; icon: string }> = {
  table: { label: '表', icon: 'table' },
  view: { label: '视图', icon: 'view' },
  function: { label: '函数', icon: 'fx' },
  procedure: { label: '存储过程', icon: 'fx' },
  trigger: { label: '触发器', icon: 'more' },
  event: { label: '事件', icon: 'clock' },
  user: { label: '用户', icon: 'user' }
}

interface Props {
  connection?: Connection
  database: string
  kind: ObjectKind
  setKind: (kind: ObjectKind) => void
  tables: TableInfo[]
  objects: ObjectItem[]
  selectedName: string
  select: (name: string) => void
  openTable: (name: string) => void
  designTable: (name?: string) => void
  duplicateTable: (name: string) => void
  truncateTable: (name: string) => void
  dropObject: (kind: ObjectKind, name: string) => void
  openExport: (table?: string, mode?: 'table' | 'database') => void
  openImport: (table?: string) => void
  refresh: () => void
  createConnection: () => void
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
  selectedName,
  select,
  openTable,
  designTable,
  duplicateTable,
  truncateTable,
  dropObject,
  openExport,
  openImport,
  refresh,
  createConnection,
  openQuery,
  search,
  filter
}: Props): React.JSX.Element {
  const [viewMode, setViewMode] = useState<'list' | 'detail' | 'tiles'>('detail')
  const [ctx, setCtx] = useState<{ x: number; y: number; name: string }>()

  const isTable = kind === 'table'
  const queryText = search.trim().toLowerCase()
  const filteredTables = tables.filter(
    (t) => t.name.toLowerCase().includes(queryText) || t.comment.toLowerCase().includes(queryText)
  )
  const filteredObjects = objects.filter(
    (o) => o.name.toLowerCase().includes(queryText) || o.comment.toLowerCase().includes(queryText)
  )
  const selectedTable = filteredTables.find((t) => t.name === selectedName) ?? filteredTables[0]
  const selectedObj = filteredObjects.find((o) => o.name === selectedName) ?? filteredObjects[0]
  const activeName = isTable ? selectedTable?.name : selectedObj?.name

  function openMenu(e: React.MouseEvent, name: string): void {
    e.preventDefault()
    select(name)
    setCtx({ x: e.clientX, y: e.clientY, name })
  }

  function menuItems(name: string): MenuItem[] {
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
    return [
      {
        label: '查看定义 / 授权',
        onClick: async () => {
          if (!connection) return
          const ddl = await window.navidog.objectDdl(connection.id, kind, name, database)
          openQuery(ddl)
        }
      },
      ...(kind !== 'user'
        ? [
            { separator: true } as MenuItem,
            {
              label: `删除${KIND_LABELS[kind].label}…`,
              danger: true,
              onClick: () => dropObject(kind, name)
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
        {isTable && (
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
              disabled={!connection || !database}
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
              disabled={!connection || !database}
              onClick={() => openImport(activeName)}
            >
              <Icon name="import" />
              导入
            </button>
            <button
              className="sb-btn"
              disabled={!connection || !database}
              onClick={() => openExport(activeName, activeName ? 'table' : 'database')}
            >
              <Icon name="export" />
              导出
            </button>
          </>
        )}
        {!isTable && (
          <>
            <select
              aria-label="对象类型"
              className="dbsel"
              style={{ marginLeft: 0 }}
              value={kind}
              onChange={(e) => setKind(e.target.value as ObjectKind)}
            >
              {(Object.keys(KIND_LABELS) as ObjectKind[]).map((k) => (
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
              disabled={!connection}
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
                openQuery(templates[kind])
              }}
            >
              <Icon name="plus" />
              新建{KIND_LABELS[kind].label}
            </button>
            {kind !== 'user' && (
              <button
                className="sb-btn"
                disabled={!activeName}
                onClick={() => activeName && dropObject(kind, activeName)}
              >
                <Icon name="trash" />
                删除
              </button>
            )}
          </>
        )}
        <button className="sb-btn" disabled={!connection} onClick={refresh}>
          <Icon name="refresh" />
          刷新
        </button>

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

      {!connection ? (
        <div className="empty">
          <Icon name="db" />
          <strong>新建 MySQL 数据库连接</strong>
          支持直连、SSL/TLS 证书校验与 SSH 跳板机隧道。
          <button className="btn blue" onClick={createConnection}>
            新建连接
          </button>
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
                  <th>名</th>
                  {viewMode === 'detail' && (
                    <>
                      <th>引擎</th>
                      <th>行数（估算）</th>
                      <th>数据大小</th>
                      <th>排序规则</th>
                      <th>创建时间</th>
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
                        <td>{t.engine}</td>
                        <td className="num">{t.rows.toLocaleString()}</td>
                        <td className="num">{formatBytes(t.dataLength)}</td>
                        <td className="mono">{t.collation}</td>
                        <td className="mono">{t.createTime}</td>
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
                <th>名</th>
                {viewMode === 'detail' && (
                  <>
                    <th>详情</th>
                    <th>创建时间</th>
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
          items={menuItems(ctx.name)}
          close={() => setCtx(undefined)}
        />
      )}
    </div>
  )
}
