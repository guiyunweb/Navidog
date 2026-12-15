import { useEffect, useState } from 'react'
import type { Connection, HistoryEntry, HistoryFilter } from '../../../shared/api'
import { Icon, Search } from './Common'

export default function History({ connections }: { connections: Connection[] }): React.JSX.Element {
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [filter, setFilter] = useState<HistoryFilter>({})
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

  async function save(): Promise<void> {
    try {
      const path = await window.navidog.exportHistory(filter)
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
          {[undefined, true, false].map((success, i) => (
            <button
              key={i}
              className={success === filter.success ? 'on' : ''}
              onClick={() => setFilter({ ...filter, success })}
            >
              {['全部', '成功', '失败'][i]}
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
        <span className="tb-spacer" />
        <button className="icon-btn" aria-label="刷新历史" onClick={() => refresh(revision + 1)}>
          <Icon name="refresh" />
        </button>
        <button className="sb-btn" disabled={!entries.length} onClick={save}>
          <Icon name="export" />
          导出 SQL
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
                <td>{row.time}</td>
                <td>{row.connection}</td>
                <td>{row.database}</td>
                <td>
                  <span className="src">{row.source}</span>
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
            {current.time} · {current.connection} › {current.database} · {current.source} ·{' '}
            {current.ms} ms
          </div>
          <pre>
            {current.sql}
            {current.error && <div className="st-err">{current.error}</div>}
          </pre>
        </div>
      )}
      <div className="botbar">
        {entries.length} 条记录
        <span title={notice} className="ellipsis">
          {notice}
        </span>
      </div>
    </div>
  )
}
