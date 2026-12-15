import { useEffect, useState } from 'react'
import type {
  Connection,
  HistoryCategory,
  HistoryEntry,
  HistoryFilter,
  HistoryRange
} from '../../../shared/api'
import { Icon, Search } from './Common'

const CATEGORIES: { key: HistoryCategory; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'read', label: '查询' },
  { key: 'write', label: '数据修改' },
  { key: 'ddl', label: '结构变更' },
  { key: 'error', label: '失败' }
]

const RANGES: { key: HistoryRange; label: string }[] = [
  { key: 'all', label: '所有时间' },
  { key: 'today', label: '今天' },
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' }
]

export default function History({
  connections,
  onOpenInQuery,
  onCopy
}: {
  connections: Connection[]
  onOpenInQuery: (sql: string) => void
  onCopy: (text: string) => void
}): React.JSX.Element {
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [filter, setFilter] = useState<HistoryFilter>({ category: 'all', range: 'all' })
  const [selected, select] = useState<number>()
  const [notice, setNotice] = useState('')
  const [revision, refresh] = useState(0)
  const current = entries.find((row) => row.id === selected) ?? entries[0]

  useEffect(() => {
    let active = true
    window.navidog
      .history(filter)
      .then((rows) => {
        if (active) setEntries(rows)
      })
      .catch((e) => {
        if (active) setNotice(String(e))
      })
    return () => {
      active = false
    }
  }, [filter, revision])

  async function save(format: 'sql' | 'xlsx'): Promise<void> {
    try {
      const path = await window.navidog.exportHistory(filter, format)
      if (path) setNotice('已导出至 ' + path)
    } catch (e) {
      setNotice(String(e))
    }
  }

  return (
    <div className="pane active history">
      <div className="subbar">
        <Search
          label="搜索 SQL、表名或错误"
          value={filter.search ?? ''}
          change={(search) => setFilter({ ...filter, search })}
        />
        <div className="seg">
          {CATEGORIES.map((c) => (
            <button
              key={c.key}
              className={(filter.category ?? 'all') === c.key ? 'on' : ''}
              onClick={() =>
                setFilter({
                  ...filter,
                  category: c.key,
                  success: c.key === 'error' ? false : undefined
                })
              }
            >
              {c.label}
            </button>
          ))}
        </div>
        <select
          className="dbsel"
          aria-label="筛选连接"
          value={filter.connection ?? ''}
          onChange={(e) => setFilter({ ...filter, connection: e.target.value || undefined })}
        >
          <option value="">所有连接</option>
          {connections.map((c) => (
            <option key={c.id}>{c.name}</option>
          ))}
        </select>
        <select
          className="dbsel"
          aria-label="筛选时间范围"
          value={filter.range ?? 'all'}
          onChange={(e) => setFilter({ ...filter, range: e.target.value as HistoryRange })}
        >
          {RANGES.map((r) => (
            <option key={r.key} value={r.key}>
              {r.label}
            </option>
          ))}
        </select>
        <span className="tb-spacer" />
        <button className="icon-btn" aria-label="刷新历史" onClick={() => refresh(revision + 1)}>
          <Icon name="refresh" />
        </button>
        <button className="sb-btn" disabled={!entries.length} onClick={() => save('sql')}>
          <Icon name="export" />
          导出 SQL
        </button>
        <button className="sb-btn" disabled={!entries.length} onClick={() => save('xlsx')}>
          <Icon name="export" />
          导出 Excel
        </button>
      </div>
      <div className="gridwrap">
        <table>
          <thead>
            <tr>
              {['时间', '连接', '库', '来源', 'SQL', '耗时', '行数', '状态'].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((row) => (
              <tr
                key={row.id}
                className={`${current === row ? 'sel' : ''} ${row.success ? '' : 'err'}`}
                onClick={() => select(row.id)}
              >
                <td className="mono">{row.time}</td>
                <td>{row.connection}</td>
                <td>{row.database}</td>
                <td>
                  <span
                    className={`src ${row.source === '数据编辑' ? 'write' : row.source === '结构变更' ? 'ddl' : ''}`}
                  >
                    {row.source}
                  </span>
                </td>
                <td className="sqlcell">{row.sql}</td>
                <td className="num">{row.ms} ms</td>
                <td className="num">{row.rowCount}</td>
                <td className={row.success ? 'st-ok' : 'st-err'}>
                  {row.success ? '成功' : '失败'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!entries.length && <div className="empty">暂无匹配的历史记录</div>}
      </div>
      {current && (
        <div className="hist-detail">
          <div className="hd-bar">
            <span>
              {current.time} · {current.connection} › {current.database} · {current.source} ·{' '}
              {current.ms} ms
            </span>
            <span className="tb-spacer" />
            <button className="sb-btn" onClick={() => onCopy(current.sql)}>
              <Icon name="copy" />
              复制 SQL
            </button>
            <button className="sb-btn primary" onClick={() => onOpenInQuery(current.sql)}>
              <Icon name="query" />
              在查询编辑器打开
            </button>
          </div>
          <pre>
            {current.sql}
            {current.error && <div className="st-err">{current.error}</div>}
          </pre>
        </div>
      )}
      <div className="botbar">
        <span>{entries.length} 条记录</span>
        <span className="spacer" />
        <span title={notice} className="ellipsis">
          {notice}
        </span>
      </div>
    </div>
  )
}
