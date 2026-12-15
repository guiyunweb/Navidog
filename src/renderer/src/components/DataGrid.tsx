import { useCallback, useEffect, useState } from 'react'
import type {
  Cell,
  ColumnInfo,
  FilterOp,
  TableDataResult,
  TableFilter,
  TableSort
} from '../../../shared/api'
import { Icon } from './Common'

const OPS: FilterOp[] = ['=', '!=', '>', '>=', '<', '<=', 'LIKE', 'IS NULL', 'IS NOT NULL']

export default function DataGrid({
  connectionId,
  database,
  table,
  onExport,
  onImport,
  onChart,
  onActivity
}: {
  connectionId: number
  database: string
  table: string
  onExport: (filters?: TableFilter[], sort?: TableSort) => void
  onImport: () => void
  onChart: (columns: string[], rows: Cell[][]) => void
  onActivity: (label: string) => void
}): React.JSX.Element {
  const [data, setData] = useState<TableDataResult>()
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(1000)
  const [showFilter, setShowFilter] = useState(false)
  const [filters, setFilters] = useState<TableFilter[]>([])
  const [draftCol, setDraftCol] = useState('')
  const [draftOp, setDraftOp] = useState<FilterOp>('=')
  const [draftVal, setDraftVal] = useState('')
  const [sort, setSort] = useState<TableSort>()
  const [viewMode, setViewMode] = useState<'grid' | 'form'>('grid')
  const [formIndex, setFormIndex] = useState(0)

  // Editing state
  const [selectedRow, setSelectedRow] = useState<number>()
  const [editingCell, setEditingCell] = useState<{ row: number; col: number; isNew: boolean }>()
  const [editText, setEditText] = useState('')
  const [edits, setEdits] = useState<Map<number, Record<string, Cell>>>(() => new Map())
  const [newRows, setNewRows] = useState<Record<string, Cell>[]>([])
  const [deletedRows, setDeletedRows] = useState<Set<number>>(() => new Set())
  const [inTx, setInTx] = useState(false)

  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [reloadSeq, setReloadSeq] = useState(0)

  const pendingCount = edits.size + newRows.length + deletedRows.size

  const triggerReload = useCallback(() => {
    setLoading(true)
    setError('')
    setReloadSeq((n) => n + 1)
  }, [])

  useEffect(() => {
    let active = true
    window.navidog
      .tableData({
        id: connectionId,
        database,
        table,
        page,
        pageSize,
        filters,
        sort
      })
      .then((res) => {
        if (!active) return
        setData(res)
        setInTx(res.inTransaction)
        setEdits(new Map())
        setNewRows([])
        setDeletedRows(new Set())
        setEditingCell(undefined)
        if (!draftCol && res.columns[0]) setDraftCol(res.columns[0].name)
        onActivity(`打开表 · ${table}`)
      })
      .catch((e) => {
        if (active) setError(String(e))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [
    connectionId,
    database,
    table,
    page,
    pageSize,
    filters,
    sort,
    draftCol,
    onActivity,
    reloadSeq
  ])

  const commit = useCallback(async () => {
    if (!data || !pendingCount || saving) return
    setSaving(true)
    setError('')
    try {
      const rowToObj = (r: Cell[]): Record<string, Cell> => {
        const obj: Record<string, Cell> = {}
        data.columns.forEach((c, idx) => {
          obj[c.name] = r[idx] ?? null
        })
        return obj
      }
      const updates: { keys: Record<string, Cell>; changes: Record<string, Cell> }[] = []
      edits.forEach((changes, idx) => {
        if (deletedRows.has(idx)) return
        const row = data.rows[idx]
        if (row) updates.push({ keys: rowToObj(row), changes })
      })
      const deletes: Record<string, Cell>[] = []
      deletedRows.forEach((idx) => {
        const row = data.rows[idx]
        if (row) deletes.push(rowToObj(row))
      })
      const res = await window.navidog.applyTableChanges(connectionId, database, table, {
        inserts: newRows,
        updates,
        deletes
      })
      onActivity(`提交修改 · ${table}（影响 ${res.affected} 行）`)
      triggerReload()
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }, [
    data,
    pendingCount,
    saving,
    edits,
    deletedRows,
    newRows,
    connectionId,
    database,
    table,
    onActivity,
    triggerReload
  ])

  function discard(): void {
    setEdits(new Map())
    setNewRows([])
    setDeletedRows(new Set())
    setEditingCell(undefined)
  }

  function addFilter(): void {
    const col = draftCol || data?.columns[0]?.name
    if (!col) return
    setFilters((prev) => [...prev, { column: col, op: draftOp, value: draftVal }])
    setDraftVal('')
    setPage(1)
  }

  function removeFilter(index: number): void {
    setFilters((prev) => prev.filter((_, i) => i !== index))
    setPage(1)
  }

  function toggleSort(col: string): void {
    setSort((prev) => {
      if (!prev || prev.column !== col) return { column: col, dir: 'ASC' }
      if (prev.dir === 'ASC') return { column: col, dir: 'DESC' }
      return undefined
    })
    setPage(1)
  }

  function startEdit(rowIdx: number, colIdx: number, isNew: boolean, value: Cell): void {
    setEditingCell({ row: rowIdx, col: colIdx, isNew })
    setEditText(value === null ? '' : String(value))
  }

  function finishEdit(setNull = false): void {
    if (!editingCell || !data) return
    const col = data.columns[editingCell.col]
    const nextVal: Cell = setNull ? null : editText
    if (editingCell.isNew) {
      setNewRows((prev) =>
        prev.map((r, i) => (i === editingCell.row ? { ...r, [col.name]: nextVal } : r))
      )
    } else {
      const origVal = data.rows[editingCell.row]?.[editingCell.col] ?? null
      setEdits((prev) => {
        const next = new Map(prev)
        const rec = { ...(next.get(editingCell.row) ?? {}) }
        if (nextVal === origVal) delete rec[col.name]
        else rec[col.name] = nextVal
        if (Object.keys(rec).length) next.set(editingCell.row, rec)
        else next.delete(editingCell.row)
        return next
      })
    }
    setEditingCell(undefined)
  }

  function addRow(): void {
    if (!data) return
    const blank: Record<string, Cell> = {}
    for (const c of data.columns) {
      if (!c.extra.toLowerCase().includes('auto_increment')) {
        blank[c.name] = c.defaultValue ?? (c.nullable ? null : '')
      }
    }
    setNewRows((prev) => [...prev, blank])
  }

  function deleteSelectedRow(): void {
    if (selectedRow === undefined) return
    if (selectedRow < 0) {
      const idx = -selectedRow - 1
      setNewRows((prev) => prev.filter((_, i) => i !== idx))
      setSelectedRow(undefined)
      return
    }
    setDeletedRows((prev) => {
      const next = new Set(prev)
      if (next.has(selectedRow)) next.delete(selectedRow)
      else next.add(selectedRow)
      return next
    })
  }

  async function runTx(op: 'begin' | 'commit' | 'rollback'): Promise<void> {
    try {
      const res = await window.navidog.txAction(connectionId, op)
      setInTx(res.inTransaction)
      onActivity(`事务 ${op.toUpperCase()}`)
      if (op !== 'begin') triggerReload()
    } catch (e) {
      setError(String(e))
    }
  }

  const columns: ColumnInfo[] = data?.columns ?? []
  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1
  const currentFormRow = data?.rows[formIndex]

  return (
    <div
      className="pane active"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          void commit()
        }
      }}
    >
      <div className="subbar">
        {!inTx ? (
          <button className="sb-btn" onClick={() => runTx('begin')}>
            <Icon name="plus" />
            开始事务
          </button>
        ) : (
          <>
            <span className="tx-badge">事务中</span>
            <button className="sb-btn primary" onClick={() => runTx('commit')}>
              <Icon name="check" />
              提交事务
            </button>
            <button className="sb-btn st-err" onClick={() => runTx('rollback')}>
              <Icon name="x" />
              回滚事务
            </button>
          </>
        )}
        <div className="tb-sep" />
        <button
          className={'sb-btn' + (showFilter || filters.length ? ' primary' : '')}
          onClick={() => setShowFilter((v) => !v)}
        >
          <Icon name="filter" />
          筛选{filters.length ? ` (${filters.length})` : ''}
        </button>
        <button
          className={'sb-btn' + (sort ? ' primary' : '')}
          disabled={!columns.length}
          onClick={() => {
            if (sort) setSort(undefined)
            else if (columns[0]) setSort({ column: columns[0].name, dir: 'ASC' })
          }}
        >
          <Icon name="sort" />
          {sort ? `${sort.column} ${sort.dir}` : '排序'}
        </button>
        <button className="sb-btn" onClick={onImport}>
          <Icon name="import" />
          导入
        </button>
        <button className="sb-btn" onClick={() => onExport(filters, sort)}>
          <Icon name="export" />
          导出
        </button>
        {data && columns.length >= 2 && data.rows.length > 0 && (
          <button
            className="sb-btn"
            onClick={() =>
              onChart(
                columns.map((c) => c.name),
                data.rows
              )
            }
          >
            <Icon name="chart" />
            图表
          </button>
        )}
        <div className="seg">
          <button
            title="网格视图"
            aria-label="网格"
            className={viewMode === 'grid' ? 'on' : ''}
            onClick={() => setViewMode('grid')}
          >
            <Icon name="table" />
          </button>
          <button
            title="表单视图"
            aria-label="表单"
            className={viewMode === 'form' ? 'on' : ''}
            onClick={() => {
              setFormIndex(selectedRow !== undefined && selectedRow >= 0 ? selectedRow : 0)
              setViewMode('form')
            }}
          >
            <Icon name="detail" />
          </button>
        </div>
      </div>

      {showFilter && (
        <div className="fbar">
          <span style={{ color: 'var(--text3)' }}>筛选</span>
          {filters.map((f, i) => (
            <span key={i} className="chip">
              <b>{f.column}</b>
              <i>{f.op}</i>
              {f.op !== 'IS NULL' && f.op !== 'IS NOT NULL' && <span>&apos;{f.value}&apos;</span>}
              <button aria-label="移除条件" onClick={() => removeFilter(i)}>
                <Icon name="x" />
              </button>
            </span>
          ))}
          <select
            className="fbar-input"
            value={draftCol || columns[0]?.name || ''}
            onChange={(e) => setDraftCol(e.target.value)}
          >
            {columns.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            className="fbar-input"
            value={draftOp}
            onChange={(e) => setDraftOp(e.target.value as FilterOp)}
          >
            {OPS.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
          {draftOp !== 'IS NULL' && draftOp !== 'IS NOT NULL' && (
            <input
              className="fbar-input"
              placeholder="值"
              value={draftVal}
              onChange={(e) => setDraftVal(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addFilter()}
              style={{ width: 120 }}
            />
          )}
          <button className="sb-btn primary" onClick={addFilter}>
            ＋ 添加条件
          </button>
        </div>
      )}

      {error && (
        <div className="error-bar" role="alert">
          {error}
          <button onClick={() => setError('')}>关闭</button>
        </div>
      )}

      {loading && !data ? (
        <div className="empty">正在加载数据…</div>
      ) : viewMode === 'form' ? (
        <div className="form-view">
          {!currentFormRow ? (
            <div className="empty">当前页无记录</div>
          ) : (
            <div className="form-card">
              <div className="row2" style={{ marginBottom: 10, justifyContent: 'space-between' }}>
                <strong>
                  记录 {formIndex + 1} / {data!.rows.length}
                </strong>
                <div className="row2">
                  <button
                    className="btn"
                    disabled={formIndex <= 0}
                    onClick={() => setFormIndex((i) => Math.max(0, i - 1))}
                  >
                    上一条
                  </button>
                  <button
                    className="btn"
                    disabled={formIndex >= data!.rows.length - 1}
                    onClick={() => setFormIndex((i) => Math.min(data!.rows.length - 1, i + 1))}
                  >
                    下一条
                  </button>
                </div>
              </div>
              {columns.map((c, colIdx) => {
                const edited = edits.get(formIndex)?.[c.name]
                const val = edited !== undefined ? edited : currentFormRow[colIdx]
                return (
                  <div className="form-row" key={c.name}>
                    <label>
                      {c.key === 'PRI' && <span className="pk">PK</span>}
                      {c.name}
                      <div style={{ fontSize: 10.5, color: 'var(--text3)' }}>{c.type}</div>
                    </label>
                    <textarea
                      value={val === null ? '' : String(val)}
                      placeholder={val === null ? 'NULL' : ''}
                      onChange={(e) => {
                        const nextVal = e.target.value
                        setEdits((prev) => {
                          const next = new Map(prev)
                          const rec = { ...(next.get(formIndex) ?? {}), [c.name]: nextVal }
                          next.set(formIndex, rec)
                          return next
                        })
                      }}
                    />
                    <button
                      className="btn"
                      title="设为 NULL"
                      disabled={!c.nullable}
                      onClick={() => {
                        setEdits((prev) => {
                          const next = new Map(prev)
                          const rec = { ...(next.get(formIndex) ?? {}), [c.name]: null }
                          next.set(formIndex, rec)
                          return next
                        })
                      }}
                    >
                      NULL
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="gridwrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                {columns.map((c) => (
                  <th
                    key={c.name}
                    title={`${c.type}${c.comment ? ' · ' + c.comment : ''}（点击排序）`}
                    onClick={() => toggleSort(c.name)}
                    style={{ cursor: 'pointer' }}
                  >
                    {c.key === 'PRI' && <span className="pk">PK</span>}
                    {c.name}
                    {sort?.column === c.name ? (sort.dir === 'ASC' ? ' ↑' : ' ↓') : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(data?.rows ?? []).map((row, rowIdx) => {
                const rowEdits = edits.get(rowIdx)
                const isDel = deletedRows.has(rowIdx)
                return (
                  <tr
                    key={rowIdx}
                    className={`${selectedRow === rowIdx ? 'sel' : ''} ${isDel ? 'delrow' : ''}`}
                    onClick={() => setSelectedRow(rowIdx)}
                  >
                    <td className="rowno">{(page - 1) * pageSize + rowIdx + 1}</td>
                    {columns.map((c, colIdx) => {
                      const isDirty = rowEdits !== undefined && c.name in rowEdits
                      const val = isDirty ? rowEdits[c.name] : row[colIdx]
                      const isEditing =
                        editingCell &&
                        !editingCell.isNew &&
                        editingCell.row === rowIdx &&
                        editingCell.col === colIdx
                      return (
                        <td
                          key={c.name}
                          title={String(val ?? 'NULL')}
                          className={`${val === null ? 'null' : typeof val === 'number' ? 'num' : ''} ${isDirty ? 'dirty' : ''}`}
                          onDoubleClick={() => startEdit(rowIdx, colIdx, false, val)}
                        >
                          {isEditing ? (
                            <div className="row2" style={{ gap: 2 }}>
                              <input
                                className="cell-edit"
                                autoFocus
                                value={editText}
                                onChange={(e) => setEditText(e.target.value)}
                                onBlur={() => finishEdit(false)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') finishEdit(false)
                                  else if (e.key === 'Escape') setEditingCell(undefined)
                                }}
                              />
                              {c.nullable && (
                                <button
                                  type="button"
                                  className="btn"
                                  style={{ height: 20, padding: '0 4px', fontSize: 10 }}
                                  onMouseDown={(e) => {
                                    e.preventDefault()
                                    finishEdit(true)
                                  }}
                                >
                                  NULL
                                </button>
                              )}
                            </div>
                          ) : (
                            (val ?? 'NULL')
                          )}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
              {newRows.map((nr, idx) => (
                <tr
                  key={'new-' + idx}
                  className={`newrow ${selectedRow === -idx - 1 ? 'sel' : ''}`}
                  onClick={() => setSelectedRow(-idx - 1)}
                >
                  <td className="rowno">＋</td>
                  {columns.map((c, colIdx) => {
                    const val = nr[c.name] ?? null
                    const isEditing =
                      editingCell &&
                      editingCell.isNew &&
                      editingCell.row === idx &&
                      editingCell.col === colIdx
                    return (
                      <td
                        key={c.name}
                        className={val === null ? 'null' : ''}
                        onDoubleClick={() => startEdit(idx, colIdx, true, val)}
                      >
                        {isEditing ? (
                          <input
                            className="cell-edit"
                            autoFocus
                            value={editText}
                            onChange={(e) => setEditText(e.target.value)}
                            onBlur={() => finishEdit(false)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') finishEdit(false)
                              else if (e.key === 'Escape') setEditingCell(undefined)
                            }}
                          />
                        ) : (
                          (val ?? 'NULL')
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="botbar">
        <button className="icon-btn" title="添加行" aria-label="添加行" onClick={addRow}>
          <Icon name="plus" />
        </button>
        <button
          className="icon-btn"
          title="标记删除选中行"
          aria-label="删除行"
          disabled={selectedRow === undefined}
          onClick={deleteSelectedRow}
        >
          <Icon name="minus" />
        </button>
        <button
          className="icon-btn st-ok"
          title="提交修改 (⌘S / Ctrl+S)"
          aria-label="提交"
          disabled={!pendingCount || saving}
          onClick={commit}
        >
          <Icon name="check" />
        </button>
        <button
          className="icon-btn st-err"
          title="放弃修改"
          aria-label="放弃"
          disabled={!pendingCount || saving}
          onClick={discard}
        >
          <Icon name="x" />
        </button>
        <button className="icon-btn" title="刷新" aria-label="刷新" onClick={triggerReload}>
          <Icon name="refresh" />
        </button>

        {pendingCount > 0 && (
          <span className="pending">
            {pendingCount} 处未提交修改 · {window.navidog.isMac ? '⌘S' : 'Ctrl+S'} 提交
          </span>
        )}
        <span
          className="ellipsis"
          style={{ color: 'var(--text3)', fontFamily: 'var(--mono)', fontSize: 11, maxWidth: 320 }}
          title={data?.sql}
        >
          {data?.sql}
        </span>

        <div className="pager">
          <select
            aria-label="每页行数"
            className="fbar-input"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value))
              setPage(1)
            }}
          >
            <option value={100}>100/页</option>
            <option value={500}>500/页</option>
            <option value={1000}>1000/页</option>
          </select>
          <button
            className="icon-btn"
            aria-label="上一页"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <Icon name="left" />
          </button>
          <span>
            第 {page} / {totalPages} 页 · 共 {data?.total.toLocaleString() ?? 0} 行
          </span>
          <button
            className="icon-btn"
            aria-label="下一页"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            <Icon name="chev" />
          </button>
        </div>
      </div>
    </div>
  )
}
