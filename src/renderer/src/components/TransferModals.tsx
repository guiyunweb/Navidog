import { useEffect, useRef, useState } from 'react'
import type {
  Cell,
  ColumnInfo,
  ExportFormat,
  ExportRequest,
  ImportPreview,
  TableFilter,
  TableSort
} from '../../../shared/api'
import { formatBytes } from '../utils'

const FORMATS: { key: ExportFormat; badge: string; color: string; title: string; ext: string }[] = [
  { key: 'xlsx', badge: 'XLS', color: '#1F7A4D', title: 'Excel', ext: '.xlsx' },
  { key: 'csv', badge: 'CSV', color: '#6B7280', title: 'CSV', ext: '.csv' },
  { key: 'sql', badge: 'SQL', color: '#B4237A', title: 'SQL 脚本', ext: '.sql' },
  { key: 'json', badge: '{ }', color: '#C2410C', title: 'JSON', ext: '.json' }
]

export function ExportModal({
  mode,
  connectionId,
  database,
  table,
  filters,
  sort,
  columns,
  rows,
  close,
  done
}: {
  mode: 'table' | 'database' | 'result'
  connectionId?: number
  database?: string
  table?: string
  filters?: TableFilter[]
  sort?: TableSort
  columns?: string[]
  rows?: Cell[][]
  close: () => void
  done: (message: string) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [format, setFormat] = useState<ExportFormat>(mode === 'database' ? 'sql' : 'xlsx')
  const [includeHeaders, setIncludeHeaders] = useState(true)
  const [bom, setBom] = useState(true)
  const [includeStructure, setIncludeStructure] = useState(true)
  const [includeData, setIncludeData] = useState(true)
  const [reveal, setReveal] = useState(true)
  const [filePath, setFilePath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  async function chooseSave(): Promise<void> {
    const base = table || database || 'export'
    const p = await window.navidog.chooseSaveFile({
      title: '选择导出位置',
      defaultPath: `${base}.${format}`,
      filters: [{ name: format.toUpperCase(), extensions: [format] }]
    })
    if (p) setFilePath(p)
  }

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const req: ExportRequest = {
        mode,
        format,
        filePath: filePath || undefined,
        includeHeaders,
        bom,
        includeStructure,
        includeData,
        reveal,
        id: connectionId,
        database,
        table,
        filters,
        sort,
        columns,
        rows
      }
      const res = await window.navidog.exportData(req)
      if (!res) {
        setBusy(false)
        return
      }
      done(`导出完成 · ${res.rows} 行 · ${formatBytes(res.bytes)} → ${res.filePath}`)
    } catch (err) {
      setError(String(err))
      setBusy(false)
    }
  }

  const availableFormats = mode === 'database' ? FORMATS.filter((f) => f.key === 'sql') : FORMATS

  return (
    <dialog className="sheet" ref={dialog} onCancel={(e) => (busy ? e.preventDefault() : close())}>
      <form onSubmit={submit}>
        <h3>
          导出
          {mode === 'database'
            ? ` · 数据库 ${database}`
            : mode === 'table'
              ? ` · 表 ${database}.${table}`
              : ' · 查询结果'}
        </h3>
        <div className="fmts">
          {availableFormats.map((f) => (
            <button
              type="button"
              key={f.key}
              className={'fmt' + (format === f.key ? ' on' : '')}
              onClick={() => {
                setFormat(f.key)
                if (filePath) setFilePath(filePath.replace(/\.[^.]+$/, '.' + f.key))
              }}
            >
              <span className="fi" style={{ background: f.color }}>
                {f.badge}
              </span>
              {f.title}
              <small>{f.ext}</small>
            </button>
          ))}
        </div>

        <fieldset className="form" disabled={busy}>
          <label>导出选项</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(format === 'xlsx' || format === 'csv') && (
              <label className="row2" style={{ textAlign: 'left' }}>
                <input
                  type="checkbox"
                  checked={includeHeaders}
                  onChange={(e) => setIncludeHeaders(e.target.checked)}
                />
                首行包含列名
              </label>
            )}
            {format === 'csv' && (
              <label className="row2" style={{ textAlign: 'left' }}>
                <input type="checkbox" checked={bom} onChange={(e) => setBom(e.target.checked)} />
                UTF-8 BOM（避免 Excel 打开中文乱码）
              </label>
            )}
            {format === 'sql' && mode !== 'result' && (
              <>
                <label className="row2" style={{ textAlign: 'left' }}>
                  <input
                    type="checkbox"
                    checked={includeStructure}
                    onChange={(e) => setIncludeStructure(e.target.checked)}
                  />
                  包含建表结构 (DDL)
                </label>
                <label className="row2" style={{ textAlign: 'left' }}>
                  <input
                    type="checkbox"
                    checked={includeData}
                    onChange={(e) => setIncludeData(e.target.checked)}
                  />
                  包含表数据 (INSERT)
                </label>
              </>
            )}
          </div>
          <label htmlFor="expPath">保存到</label>
          <div className="row2">
            <input
              id="expPath"
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="留空则在点击导出时弹窗选择"
            />
            <button type="button" className="btn" onClick={chooseSave}>
              选择…
            </button>
          </div>
        </fieldset>

        {error && (
          <p role="alert" className="st-err">
            {error}
          </p>
        )}

        <div className="sheet-foot">
          <label className="row2" style={{ fontSize: 12 }}>
            <input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} />
            完成后在文件管理器中显示
          </label>
          <span className="tb-spacer" />
          <button type="button" className="btn" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="btn blue" disabled={busy}>
            {busy ? '导出中…' : '导出'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

export function ImportModal({
  connectionId,
  database,
  tables,
  defaultTable,
  close,
  done
}: {
  connectionId: number
  database: string
  tables: string[]
  defaultTable?: string
  close: () => void
  done: (message: string) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [format, setFormat] = useState<'csv' | 'json' | 'sql'>('csv')
  const [table, setTable] = useState(defaultTable ?? tables[0] ?? '')
  const [filePath, setFilePath] = useState('')
  const [delimiter, setDelimiter] = useState(',')
  const [skipHeader, setSkipHeader] = useState(true)
  const [preview, setPreview] = useState<ImportPreview>()
  const [targetCols, setTargetCols] = useState<ColumnInfo[]>([])
  const [columnMap, setColumnMap] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  useEffect(() => {
    if (!table || format === 'sql') return
    window.navidog
      .tableDetail(connectionId, database, table)
      .then((d) => setTargetCols(d.columns))
      .catch(() => setTargetCols([]))
  }, [connectionId, database, table, format])

  async function pickFile(): Promise<void> {
    const extMap = { csv: ['csv', 'tsv', 'txt'], json: ['json'], sql: ['sql'] }
    const p = await window.navidog.chooseFile({
      title: '选择要导入的文件',
      filters: [{ name: format.toUpperCase(), extensions: extMap[format] }]
    })
    if (!p) return
    setFilePath(p)
    setError('')
    try {
      const pv = await window.navidog.previewImport(p, format, delimiter)
      setPreview(pv)
      if (format !== 'sql') {
        const auto: Record<string, string> = {}
        const colNames = new Set(targetCols.map((c) => c.name))
        for (const h of pv.headers) {
          auto[h] = colNames.has(h) ? h : targetCols.length ? '' : h
        }
        setColumnMap(auto)
      }
    } catch (e) {
      setError(String(e))
    }
  }

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!filePath || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await window.navidog.runImport({
        id: connectionId,
        database,
        table: format === 'sql' ? undefined : table,
        format,
        filePath,
        skipHeader,
        delimiter,
        columnMap: format === 'sql' ? undefined : columnMap
      })
      done(`${res.message}（${res.ms} ms）`)
    } catch (err) {
      setError(String(err))
      setBusy(false)
    }
  }

  return (
    <dialog
      className="sheet wide"
      ref={dialog}
      onCancel={(e) => (busy ? e.preventDefault() : close())}
    >
      <form onSubmit={submit}>
        <h3>导入向导 · {database}</h3>
        <fieldset className="form" disabled={busy}>
          <label>文件格式</label>
          <div className="row2">
            {(['csv', 'json', 'sql'] as const).map((f) => (
              <label key={f} className="row2" style={{ textAlign: 'left' }}>
                <input
                  type="radio"
                  name="impfmt"
                  checked={format === f}
                  onChange={() => {
                    setFormat(f)
                    setPreview(undefined)
                  }}
                />
                {f.toUpperCase()}
              </label>
            ))}
          </div>

          {format !== 'sql' && (
            <>
              <label htmlFor="impTable">目标表</label>
              <select id="impTable" value={table} onChange={(e) => setTable(e.target.value)}>
                {tables.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </>
          )}

          <label htmlFor="impFile">源文件</label>
          <div className="row2">
            <input
              id="impFile"
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="选择本地文件"
            />
            <button type="button" className="btn" onClick={pickFile}>
              选择文件…
            </button>
          </div>

          {format === 'csv' && (
            <>
              <label>CSV 选项</label>
              <div className="row2">
                <span>分隔符</span>
                <input
                  value={delimiter}
                  onChange={(e) => setDelimiter(e.target.value)}
                  style={{ width: 48, flex: 'none' }}
                />
                <label className="row2" style={{ textAlign: 'left' }}>
                  <input
                    type="checkbox"
                    checked={skipHeader}
                    onChange={(e) => setSkipHeader(e.target.checked)}
                  />
                  首行为表头
                </label>
              </div>
            </>
          )}
        </fieldset>

        {preview && format !== 'sql' && preview.headers.length > 0 && targetCols.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              字段映射（共检测到约 {preview.totalRows} 行）
            </div>
            <div
              className="gridwrap"
              style={{ maxHeight: 160, border: '1px solid var(--line)', borderRadius: 6 }}
            >
              <table>
                <thead>
                  <tr>
                    <th>源字段</th>
                    <th>目标表字段</th>
                    <th>样例值</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.headers.map((h, i) => (
                    <tr key={h + i}>
                      <td className="mono">{h}</td>
                      <td>
                        <select
                          className="fbar-input"
                          value={columnMap[h] ?? ''}
                          onChange={(e) =>
                            setColumnMap((prev) => ({ ...prev, [h]: e.target.value }))
                          }
                        >
                          <option value="">（忽略此列）</option>
                          {targetCols.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name} ({c.type})
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="mono">{preview.sampleRows[0]?.[i] ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {preview && format === 'sql' && (
          <pre className="ddl" style={{ marginTop: 12, maxHeight: 160, overflow: 'auto' }}>
            {preview.sampleRows.map((r) => r[0]).join('\n')}
          </pre>
        )}

        {error && (
          <p role="alert" className="st-err">
            {error}
          </p>
        )}

        <div className="sheet-foot">
          <span className="tb-spacer" />
          <button type="button" className="btn" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="btn blue" disabled={busy || !filePath || (format !== 'sql' && !table)}>
            {busy ? '导入中…' : '开始导入'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
