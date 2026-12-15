import { useState } from 'react'
import type { Connection, QueryResult, TableInfo } from '../../../shared/api'
import { Icon, Results, Search } from './Common'

interface Props {
  connection?: Connection
  tables: TableInfo[]
  selected?: TableInfo
  select: (name: string) => void
  open: (table: TableInfo) => void
  preview?: QueryResult
  back: () => void
  refresh: () => void
  create: () => void
  query: () => void
  search: string
  filter: (value: string) => void
}

export default function Objects({
  connection,
  tables,
  selected,
  select,
  open,
  preview,
  back,
  refresh,
  create,
  query,
  search,
  filter
}: Props): React.JSX.Element {
  const [tiles, setTiles] = useState(false)
  if (preview)
    return (
      <div className="pane active">
        <div className="subbar">
          <button className="sb-btn" onClick={back}>
            <Icon name="list" />
            返回对象
          </button>
          <span className="tb-sep" />
          {selected?.name} · 最多 1000 行
          <button
            className="icon-btn"
            aria-label="重新加载"
            onClick={() => selected && open(selected)}
          >
            <Icon name="refresh" />
          </button>
        </div>
        <Results result={preview} />
      </div>
    )
  const matches = tables.filter((t) => t.name.toLowerCase().includes(search.toLowerCase()))
  const canOpen = selected && matches.includes(selected)
  return (
    <div className="pane active">
      <div className="subbar">
        <button
          className="sb-btn primary"
          disabled={!canOpen}
          onClick={() => selected && open(selected)}
        >
          <Icon name="open" />
          打开表
        </button>
        <button className="sb-btn" disabled={!connection} onClick={refresh}>
          <Icon name="refresh" />
          刷新
        </button>
        <button className="sb-btn" disabled={!connection} onClick={query}>
          <Icon name="query" />
          查询
        </button>
        <div className="seg">
          <button aria-label="列表" className={!tiles ? 'on' : ''} onClick={() => setTiles(false)}>
            <Icon name="list" />
          </button>
          <button aria-label="图标" className={tiles ? 'on' : ''} onClick={() => setTiles(true)}>
            <Icon name="grid4" />
          </button>
        </div>
        <Search label="筛选表" value={search} change={filter} />
      </div>
      {!connection ? (
        <div className="empty">
          <Icon name="db" />
          <strong>连接 SQLite 数据库</strong>选择已有文件，或新建一个本地数据库。
          <button className="btn blue" onClick={create}>
            新建连接
          </button>
        </div>
      ) : !matches.length ? (
        <div className="empty">
          <Icon name="table" />
          {tables.length ? '没有匹配的表' : '数据库中暂无表'}
          {!tables.length && (
            <button className="btn" onClick={query}>
              打开查询编辑器
            </button>
          )}
        </div>
      ) : tiles ? (
        <div className="tiles" style={{ display: 'flex' }}>
          {matches.map((t) => (
            <button
              key={t.name}
              className={'tile' + (selected === t ? ' sel' : '')}
              onClick={() => select(t.name)}
              onDoubleClick={() => open(t)}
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
                <th>引擎</th>
                <th>库</th>
                <th>建表 SQL</th>
              </tr>
            </thead>
            <tbody>
              {matches.map((t) => (
                <tr
                  key={t.name}
                  className={selected === t ? 'sel' : ''}
                  onClick={() => select(t.name)}
                  onDoubleClick={() => open(t)}
                >
                  <td>
                    <span className="obj-ico">
                      <Icon name="table" />
                      {t.name}
                    </span>
                  </td>
                  <td>SQLite</td>
                  <td>main</td>
                  <td className="sqlcell">{t.ddl}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
