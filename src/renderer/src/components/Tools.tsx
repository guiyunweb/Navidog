import { useEffect, useState } from 'react'
import type { AutoJob, BackupRecord, Cell, Connection, ErModel } from '../../../shared/api'
import { Icon } from './Common'
import { formatBytes } from '../utils'

/* ---------------- 备份管理 ---------------- */
export function BackupPane({
  connection,
  database,
  onNotice
}: {
  connection?: Connection
  database: string
  onNotice: (msg: string) => void
}): React.JSX.Element {
  const [list, setList] = useState<BackupRecord[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [seq, setSeq] = useState(0)
  const connId = connection?.id

  useEffect(() => {
    let active = true
    window.navidog
      .backups(connId)
      .then((rows) => active && setList(rows))
      .catch((e) => active && setError(String(e)))
    return () => {
      active = false
    }
  }, [connId, seq])

  const load = (): void => setSeq((n) => n + 1)

  async function create(): Promise<void> {
    if (!connection || !database || busy) return
    setBusy(true)
    setError('')
    try {
      const rec = await window.navidog.createBackup(connection.id, database, name)
      setName('')
      onNotice(`已创建备份「${rec.name}」(${formatBytes(rec.size)})`)
      load()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  async function restore(rec: BackupRecord): Promise<void> {
    if (
      !window.confirm(
        `确定要将备份「${rec.name}」还原到数据库 ${rec.database} 吗？现有表将被覆盖。`
      )
    )
      return
    setBusy(true)
    setError('')
    try {
      const res = await window.navidog.restoreBackup(rec.id)
      onNotice(`还原完成 · 执行 ${res.executed} 条语句（${res.ms} ms）`)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  async function remove(rec: BackupRecord): Promise<void> {
    if (!window.confirm(`确定删除备份「${rec.name}」？`)) return
    await window.navidog.deleteBackup(rec.id)
    onNotice(`已删除备份「${rec.name}」`)
    load()
  }

  return (
    <div className="pane active">
      <div className="subbar">
        <input
          className="fbar-input"
          placeholder="可选：备份名称"
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={{ width: 180 }}
        />
        <button
          className="sb-btn primary"
          disabled={!connection || !database || busy}
          onClick={create}
        >
          <Icon name="backup" />
          {busy ? '处理中…' : `备份当前库 (${database || '未选库'})`}
        </button>
        <button className="sb-btn" onClick={load}>
          <Icon name="refresh" />
          刷新
        </button>
      </div>
      {error && (
        <div className="error-bar" role="alert">
          {error}
          <button onClick={() => setError('')}>关闭</button>
        </div>
      )}
      {!list.length ? (
        <div className="empty">
          <Icon name="backup" />
          <strong>暂无备份快照</strong>
          选择数据库后点击「备份当前库」，即可生成完整 SQL 结构与数据快照。
        </div>
      ) : (
        <div className="gridwrap">
          <table>
            <thead>
              <tr>
                <th>名称</th>
                <th>连接</th>
                <th>数据库</th>
                <th>大小</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.id}>
                  <td>{b.name}</td>
                  <td>{b.connectionName}</td>
                  <td>{b.database}</td>
                  <td className="num">{formatBytes(b.size)}</td>
                  <td className="mono">{b.createdAt}</td>
                  <td>
                    <div className="row2">
                      <button className="sb-btn primary" disabled={busy} onClick={() => restore(b)}>
                        还原
                      </button>
                      <button
                        className="sb-btn"
                        onClick={() => window.navidog.revealFile(b.filePath)}
                      >
                        定位文件
                      </button>
                      <button className="sb-btn st-err" disabled={busy} onClick={() => remove(b)}>
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/* ---------------- 自动运行（定时任务） ---------------- */
export function AutoRunPane({
  connections,
  currentConnection,
  currentDb,
  onNotice
}: {
  connections: Connection[]
  currentConnection?: Connection
  currentDb: string
  onNotice: (msg: string) => void
}): React.JSX.Element {
  const [jobs, setJobs] = useState<AutoJob[]>([])
  const [editing, setEditing] = useState<Partial<AutoJob>>()
  const [busyId, setBusyId] = useState<number>()
  const [error, setError] = useState('')
  const [seq, setSeq] = useState(0)

  useEffect(() => {
    let active = true
    window.navidog
      .autoJobs()
      .then((rows) => active && setJobs(rows))
      .catch((e) => active && setError(String(e)))
    return () => {
      active = false
    }
  }, [seq])

  const load = (): void => setSeq((n) => n + 1)

  async function saveJob(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!editing?.name?.trim() || !editing.connectionId) return
    try {
      await window.navidog.saveAutoJob({
        id: editing.id,
        name: editing.name.trim(),
        connectionId: editing.connectionId,
        database: editing.database ?? '',
        kind: editing.kind ?? 'query',
        sql: editing.sql ?? '',
        intervalMinutes: Number(editing.intervalMinutes) || 60,
        enabled: editing.enabled !== false
      })
      setEditing(undefined)
      onNotice('已保存自动运行任务')
      load()
    } catch (err) {
      setError(String(err))
    }
  }

  async function runNow(job: AutoJob): Promise<void> {
    setBusyId(job.id)
    try {
      const updated = await window.navidog.runAutoJob(job.id)
      onNotice(
        updated.lastStatus === 'ok'
          ? `任务「${job.name}」执行成功：${updated.lastMessage}`
          : `任务「${job.name}」执行失败：${updated.lastMessage}`
      )
      load()
    } finally {
      setBusyId(undefined)
    }
  }

  async function toggleJob(job: AutoJob): Promise<void> {
    await window.navidog.saveAutoJob({ ...job, enabled: !job.enabled })
    load()
  }

  async function removeJob(job: AutoJob): Promise<void> {
    if (!window.confirm(`确定删除定时任务「${job.name}」？`)) return
    await window.navidog.deleteAutoJob(job.id)
    load()
  }

  return (
    <div className="pane active">
      <div className="subbar">
        <button
          className="sb-btn primary"
          disabled={!connections.length}
          onClick={() =>
            setEditing({
              name: '',
              connectionId: currentConnection?.id ?? connections[0]?.id,
              database: currentDb,
              kind: 'query',
              sql: 'SELECT NOW();',
              intervalMinutes: 60,
              enabled: true
            })
          }
        >
          <Icon name="plus" />
          新建计划任务
        </button>
        <button className="sb-btn" onClick={load}>
          <Icon name="refresh" />
          刷新
        </button>
      </div>

      {error && (
        <div className="error-bar" role="alert">
          {error}
          <button onClick={() => setError('')}>关闭</button>
        </div>
      )}

      {editing && (
        <div className="tool-grid" style={{ flex: 'none' }}>
          <form className="card" onSubmit={saveJob}>
            <h4>{editing.id ? '编辑自动运行任务' : '新建自动运行任务'}</h4>
            <fieldset className="form">
              <label>任务名</label>
              <input
                required
                value={editing.name ?? ''}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="例如：每小时备份 / 清理日志"
              />
              <label>连接</label>
              <select
                value={editing.connectionId ?? ''}
                onChange={(e) => setEditing({ ...editing, connectionId: Number(e.target.value) })}
              >
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <label>数据库</label>
              <input
                value={editing.database ?? ''}
                onChange={(e) => setEditing({ ...editing, database: e.target.value })}
                placeholder="目标库名"
              />
              <label>任务类型</label>
              <div className="row2">
                <select
                  value={editing.kind ?? 'query'}
                  onChange={(e) =>
                    setEditing({ ...editing, kind: e.target.value as 'query' | 'backup' })
                  }
                >
                  <option value="query">执行 SQL 脚本</option>
                  <option value="backup">自动备份数据库</option>
                </select>
                <label style={{ width: 'auto' }}>间隔(分钟)</label>
                <input
                  type="number"
                  min={1}
                  value={editing.intervalMinutes ?? 60}
                  onChange={(e) =>
                    setEditing({ ...editing, intervalMinutes: Number(e.target.value) })
                  }
                  style={{ width: 80, flex: 'none' }}
                />
              </div>
              {editing.kind !== 'backup' && (
                <>
                  <label>SQL 语句</label>
                  <textarea
                    rows={4}
                    style={{ fontFamily: 'var(--mono)', fontSize: 12 }}
                    value={editing.sql ?? ''}
                    onChange={(e) => setEditing({ ...editing, sql: e.target.value })}
                  />
                </>
              )}
            </fieldset>
            <div className="sheet-foot" style={{ marginTop: 12 }}>
              <span className="tb-spacer" />
              <button type="button" className="btn" onClick={() => setEditing(undefined)}>
                取消
              </button>
              <button className="btn blue">保存</button>
            </div>
          </form>
        </div>
      )}

      {!jobs.length ? (
        <div className="empty">
          <Icon name="clock" />
          <strong>暂无自动运行任务</strong>
          可创建定时执行 SQL 或自动备份数据库的计划任务（应用运行期间自动调度）。
        </div>
      ) : (
        <div className="gridwrap">
          <table>
            <thead>
              <tr>
                <th>任务名</th>
                <th>类型</th>
                <th>连接 / 库</th>
                <th>间隔</th>
                <th>状态</th>
                <th>上次执行</th>
                <th>最近结果</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const connName =
                  connections.find((c) => c.id === j.connectionId)?.name ?? `#${j.connectionId}`
                return (
                  <tr key={j.id}>
                    <td>{j.name}</td>
                    <td>{j.kind === 'backup' ? '自动备份' : 'SQL 脚本'}</td>
                    <td>
                      {connName} › {j.database || '默认'}
                    </td>
                    <td className="num">每 {j.intervalMinutes} 分钟</td>
                    <td className={j.enabled ? 'st-ok' : ''}>{j.enabled ? '已启用' : '已暂停'}</td>
                    <td className="mono">{j.lastRunAt ?? '—'}</td>
                    <td className={j.lastStatus === 'error' ? 'st-err' : 'st-ok'}>
                      {j.lastMessage ?? '—'}
                    </td>
                    <td>
                      <div className="row2">
                        <button
                          className="sb-btn primary"
                          disabled={busyId === j.id}
                          onClick={() => runNow(j)}
                        >
                          {busyId === j.id ? '运行中…' : '立即运行'}
                        </button>
                        <button className="sb-btn" onClick={() => toggleJob(j)}>
                          {j.enabled ? '暂停' : '启用'}
                        </button>
                        <button className="sb-btn" onClick={() => setEditing(j)}>
                          编辑
                        </button>
                        <button className="sb-btn st-err" onClick={() => removeJob(j)}>
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/* ---------------- ER 模型图 ---------------- */
export function ErModelPane({
  connection,
  database,
  onNotice
}: {
  connection?: Connection
  database: string
  onNotice: (msg: string) => void
}): React.JSX.Element {
  const [model, setModel] = useState<ErModel>()
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({})
  const [zoom, setZoom] = useState(1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [seq, setSeq] = useState(0)
  const connId = connection?.id

  useEffect(() => {
    if (!connId || !database) return
    let active = true
    window.navidog
      .erModel(connId, database)
      .then((m) => {
        if (!active) return
        setModel(m)
        const cols = Math.max(1, Math.ceil(Math.sqrt(m.tables.length)))
        const pos: Record<string, { x: number; y: number }> = {}
        m.tables.forEach((t, i) => {
          const col = i % cols
          const row = Math.floor(i / cols)
          pos[t.name] = { x: 30 + col * 290, y: 30 + row * 260 }
        })
        setPositions(pos)
      })
      .catch((e) => active && setError(String(e)))
      .finally(() => active && setLoading(false))
    return () => {
      active = false
    }
  }, [connId, database, seq])

  const load = (): void => {
    setLoading(true)
    setError('')
    setSeq((n) => n + 1)
  }

  function startDrag(tableName: string, e: React.MouseEvent): void {
    e.preventDefault()
    const orig = positions[tableName] ?? { x: 0, y: 0 }
    const startX = e.clientX
    const startY = e.clientY
    const onMove = (ev: MouseEvent): void => {
      setPositions((prev) => ({
        ...prev,
        [tableName]: {
          x: Math.max(10, orig.x + (ev.clientX - startX) / zoom),
          y: Math.max(10, orig.y + (ev.clientY - startY) / zoom)
        }
      }))
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  async function exportSvg(): Promise<void> {
    const svg = document.getElementById('er-svg')
    if (!svg) return
    const p = await window.navidog.chooseSaveFile({
      title: '导出 ER 图 SVG',
      defaultPath: `${database}-er.svg`,
      filters: [{ name: 'SVG', extensions: ['svg'] }]
    })
    if (!p) return
    await window.navidog.writeTextFile(p, svg.outerHTML)
    onNotice('已导出 ER 图至 ' + p)
  }

  const cardWidth = 230
  const maxRight = Math.max(900, ...Object.values(positions).map((p) => p.x + cardWidth + 60))
  const maxBottom = Math.max(
    600,
    ...(model?.tables ?? []).map((t) => {
      const p = positions[t.name] ?? { x: 0, y: 0 }
      return p.y + 40 + Math.min(12, t.columns.length) * 20 + 60
    })
  )

  return (
    <div className="pane active">
      <div className="subbar">
        <button className="sb-btn" disabled={!connection || !database} onClick={load}>
          <Icon name="refresh" />
          重新生成 ({database || '未选库'})
        </button>
        <button className="sb-btn" onClick={() => setZoom((z) => Math.max(0.5, z - 0.1))}>
          缩小
        </button>
        <span style={{ fontSize: 12, color: 'var(--text2)' }}>{Math.round(zoom * 100)}%</span>
        <button className="sb-btn" onClick={() => setZoom((z) => Math.min(1.6, z + 0.1))}>
          放大
        </button>
        <button className="sb-btn" disabled={!model?.tables.length} onClick={exportSvg}>
          <Icon name="export" />
          导出 SVG
        </button>
        <span className="tb-spacer" />
        <span style={{ fontSize: 11.5, color: 'var(--text3)' }}>
          {model
            ? `${model.tables.length} 张表 · ${model.relations.length} 条外键关系（可拖拽卡片）`
            : ''}
        </span>
      </div>

      {error && (
        <div className="error-bar" role="alert">
          {error}
          <button onClick={() => setError('')}>关闭</button>
        </div>
      )}

      {!connection || !database ? (
        <div className="empty">
          <Icon name="model" />
          请先在左侧选择一个数据库以生成 ER 模型图
        </div>
      ) : loading ? (
        <div className="empty">正在分析表结构与外键关系…</div>
      ) : !model?.tables.length ? (
        <div className="empty">当前数据库暂无表</div>
      ) : (
        <div className="er-canvas">
          <svg
            id="er-svg"
            xmlns="http://www.w3.org/2000/svg"
            width={maxRight * zoom}
            height={maxBottom * zoom}
            viewBox={`0 0 ${maxRight} ${maxBottom}`}
          >
            <defs>
              <marker
                id="er-arrow"
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="3.5"
                orient="auto"
              >
                <polygon points="0 0, 8 3.5, 0 7" fill="#2563EB" />
              </marker>
            </defs>
            {/* Relations */}
            {model.relations.map((rel, i) => {
              const from = positions[rel.fromTable]
              const to = positions[rel.toTable]
              if (!from || !to) return null
              const x1 = from.x + cardWidth
              const y1 = from.y + 44
              const x2 = to.x
              const y2 = to.y + 44
              const mx = (x1 + x2) / 2
              return (
                <g key={rel.name + i}>
                  <path
                    d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                    fill="none"
                    stroke="#2563EB"
                    strokeWidth="1.6"
                    markerEnd="url(#er-arrow)"
                  />
                </g>
              )
            })}
            {/* Tables */}
            {model.tables.map((t) => {
              const pos = positions[t.name] ?? { x: 20, y: 20 }
              const visibleCols = t.columns.slice(0, 14)
              const h = 32 + visibleCols.length * 20 + (t.columns.length > 14 ? 18 : 6)
              return (
                <g
                  key={t.name}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  style={{ cursor: 'grab' }}
                  onMouseDown={(e) => startDrag(t.name, e)}
                >
                  <rect
                    width={cardWidth}
                    height={h}
                    rx="7"
                    fill="var(--win)"
                    stroke="var(--line-strong)"
                    strokeWidth="1"
                  />
                  <rect width={cardWidth} height="28" rx="7" fill="var(--accent)" />
                  <rect y="20" width={cardWidth} height="8" fill="var(--accent)" />
                  <text
                    x="10"
                    y="18"
                    fill="#fff"
                    fontSize="12"
                    fontWeight="600"
                    fontFamily="sans-serif"
                  >
                    {t.name.slice(0, 26)}
                  </text>
                  {visibleCols.map((c, idx) => (
                    <g key={c.name} transform={`translate(0, ${32 + idx * 20})`}>
                      <text
                        x="10"
                        y="13"
                        fill={c.key === 'PRI' ? '#D97706' : 'var(--text)'}
                        fontSize="11"
                        fontWeight={c.key === 'PRI' ? '700' : '400'}
                        fontFamily="monospace"
                      >
                        {c.key === 'PRI' ? 'PK ' : ''}
                        {c.name.slice(0, 16)}
                      </text>
                      <text
                        x={cardWidth - 8}
                        y="13"
                        textAnchor="end"
                        fill="var(--text3)"
                        fontSize="10"
                        fontFamily="monospace"
                      >
                        {c.type.slice(0, 14)}
                      </text>
                    </g>
                  ))}
                  {t.columns.length > 14 && (
                    <text
                      x="10"
                      y={h - 6}
                      fill="var(--text3)"
                      fontSize="10"
                      fontFamily="sans-serif"
                    >
                      … 还有 {t.columns.length - 14} 列
                    </text>
                  )}
                </g>
              )
            })}
          </svg>
        </div>
      )}
    </div>
  )
}

/* ---------------- 数据图表可视化 ---------------- */
const PALETTE = [
  '#2563EB',
  '#0D9488',
  '#D97706',
  '#DC2626',
  '#7C3AED',
  '#059669',
  '#DB2777',
  '#4F46E5'
]

export function ChartPane({
  source
}: {
  source?: { title: string; columns: string[]; rows: Cell[][] }
}): React.JSX.Element {
  const cols = source?.columns ?? []
  const rows = source?.rows ?? []
  const [chartType, setChartType] = useState<'bar' | 'line' | 'pie'>('bar')
  const [xChoice, setXChoice] = useState<{ src: unknown; idx: number }>({ src: source, idx: 0 })
  const [yChoice, setYChoice] = useState<{ src: unknown; idx: number }>({ src: source, idx: -1 })

  const defaultY = (() => {
    const numericIdx = cols.findIndex(
      (_, ci) => ci > 0 && rows.some((r) => r[ci] !== null && !Number.isNaN(Number(r[ci])))
    )
    return numericIdx >= 0 ? numericIdx : Math.min(1, Math.max(0, cols.length - 1))
  })()
  const xIdx = xChoice.src === source ? xChoice.idx : 0
  const yIdx = yChoice.src === source && yChoice.idx >= 0 ? yChoice.idx : defaultY
  const setXIdx = (idx: number): void => setXChoice({ src: source, idx })
  const setYIdx = (idx: number): void => setYChoice({ src: source, idx })

  if (!source || !cols.length || !rows.length) {
    return (
      <div className="pane active">
        <div className="empty">
          <Icon name="chart" />
          <strong>数据图表</strong>
          在「查询结果」或「表数据」底部点击「图表」按钮，即可快速生成柱状图、折线图或饼图。
        </div>
      </div>
    )
  }

  const points = rows.slice(0, 30).map((r) => ({
    label: String(r[xIdx] ?? 'NULL'),
    value: Number(r[yIdx] ?? 0) || 0
  }))
  const maxVal = Math.max(1, ...points.map((p) => Math.abs(p.value)))
  const sumVal = Math.max(
    1,
    points.reduce((acc, p) => acc + Math.max(0, p.value), 0)
  )

  const w = 780
  const h = 400
  const pad = { top: 30, right: 30, bottom: 70, left: 70 }
  const plotW = w - pad.left - pad.right
  const plotH = h - pad.top - pad.bottom

  return (
    <div className="pane active">
      <div className="subbar">
        <span style={{ fontWeight: 600, fontSize: 12, marginRight: 8 }}>{source.title}</span>
        <div className="seg" style={{ marginLeft: 0 }}>
          {(
            [
              ['bar', '柱状图'],
              ['line', '折线图'],
              ['pie', '饼图']
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              style={{ width: 'auto', padding: '0 10px', fontSize: 12 }}
              className={chartType === k ? 'on' : ''}
              onClick={() => setChartType(k)}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="row2" style={{ marginLeft: 10, fontSize: 12 }}>
          <span>维度 (X)</span>
          <select
            className="fbar-input"
            value={xIdx}
            onChange={(e) => setXIdx(Number(e.target.value))}
          >
            {cols.map((c, i) => (
              <option key={c + i} value={i}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="row2" style={{ marginLeft: 8, fontSize: 12 }}>
          <span>数值 (Y)</span>
          <select
            className="fbar-input"
            value={yIdx}
            onChange={(e) => setYIdx(Number(e.target.value))}
          >
            {cols.map((c, i) => (
              <option key={c + i} value={i}>
                {c}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="chart-wrap">
        {chartType === 'pie' ? (
          <svg width={680} height={380} viewBox="0 0 680 380">
            {(() => {
              let angle = -Math.PI / 2
              const cx = 200
              const cy = 190
              const r = 140
              return points.slice(0, 12).map((p, i) => {
                const frac = Math.max(0, p.value) / sumVal
                const nextAngle = angle + frac * Math.PI * 2
                const x1 = cx + r * Math.cos(angle)
                const y1 = cy + r * Math.sin(angle)
                const x2 = cx + r * Math.cos(nextAngle)
                const y2 = cy + r * Math.sin(nextAngle)
                const large = frac > 0.5 ? 1 : 0
                const d =
                  frac >= 0.999
                    ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
                    : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`
                angle = nextAngle
                const color = PALETTE[i % PALETTE.length]
                return (
                  <g key={i}>
                    <path d={d} fill={color} stroke="var(--win)" strokeWidth="1.5">
                      <title>
                        {p.label}: {p.value} ({(frac * 100).toFixed(1)}%)
                      </title>
                    </path>
                    <rect x={390} y={36 + i * 24} width={12} height={12} rx={3} fill={color} />
                    <text x={410} y={46 + i * 24} fontSize={12} fill="var(--text)">
                      {p.label.slice(0, 18)} · {p.value} ({(frac * 100).toFixed(1)}%)
                    </text>
                  </g>
                )
              })
            })()}
          </svg>
        ) : (
          <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
            {/* Axes */}
            <line
              x1={pad.left}
              y1={pad.top}
              x2={pad.left}
              y2={h - pad.bottom}
              stroke="var(--line-strong)"
            />
            <line
              x1={pad.left}
              y1={h - pad.bottom}
              x2={w - pad.right}
              y2={h - pad.bottom}
              stroke="var(--line-strong)"
            />
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const y = h - pad.bottom - t * plotH
              return (
                <g key={t}>
                  <line
                    x1={pad.left}
                    y1={y}
                    x2={w - pad.right}
                    y2={y}
                    stroke="var(--line)"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={pad.left - 8}
                    y={y + 4}
                    textAnchor="end"
                    fontSize={10.5}
                    fill="var(--text3)"
                  >
                    {Math.round(maxVal * t).toLocaleString()}
                  </text>
                </g>
              )
            })}

            {chartType === 'bar' &&
              points.map((p, i) => {
                const slot = plotW / Math.max(1, points.length)
                const bw = Math.max(6, Math.min(44, slot * 0.65))
                const bh = (Math.max(0, p.value) / maxVal) * plotH
                const x = pad.left + i * slot + (slot - bw) / 2
                const y = h - pad.bottom - bh
                return (
                  <g key={i}>
                    <rect x={x} y={y} width={bw} height={bh} rx={3} fill={PALETTE[0]}>
                      <title>
                        {p.label}: {p.value}
                      </title>
                    </rect>
                    <text
                      x={x + bw / 2}
                      y={h - pad.bottom + 16}
                      textAnchor="middle"
                      fontSize={10.5}
                      fill="var(--text2)"
                    >
                      {p.label.slice(0, 10)}
                    </text>
                  </g>
                )
              })}

            {chartType === 'line' && points.length > 0 && (
              <>
                <polyline
                  fill="none"
                  stroke={PALETTE[0]}
                  strokeWidth={2.2}
                  points={points
                    .map((p, i) => {
                      const x = pad.left + (i / Math.max(1, points.length - 1)) * plotW
                      const y = h - pad.bottom - (Math.max(0, p.value) / maxVal) * plotH
                      return `${x},${y}`
                    })
                    .join(' ')}
                />
                {points.map((p, i) => {
                  const x = pad.left + (i / Math.max(1, points.length - 1)) * plotW
                  const y = h - pad.bottom - (Math.max(0, p.value) / maxVal) * plotH
                  return (
                    <g key={i}>
                      <circle cx={x} cy={y} r={4} fill={PALETTE[0]}>
                        <title>
                          {p.label}: {p.value}
                        </title>
                      </circle>
                      <text
                        x={x}
                        y={h - pad.bottom + 16}
                        textAnchor="middle"
                        fontSize={10.5}
                        fill="var(--text2)"
                      >
                        {p.label.slice(0, 10)}
                      </text>
                    </g>
                  )
                })}
              </>
            )}
          </svg>
        )}
      </div>
    </div>
  )
}
