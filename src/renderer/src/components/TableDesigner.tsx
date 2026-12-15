import { useEffect, useMemo, useState } from 'react'
import type { ColumnInfo } from '../../../shared/api'
import { Icon } from './Common'

interface DraftCol {
  uid: number
  originalName?: string
  name: string
  type: string
  nullable: boolean
  pk: boolean
  autoInc: boolean
  defaultValue: string
  comment: string
}

const COMMON_TYPES = [
  'BIGINT',
  'INT',
  'TINYINT',
  'DECIMAL(12,2)',
  'DOUBLE',
  'VARCHAR(255)',
  'VARCHAR(64)',
  'CHAR(36)',
  'TEXT',
  'LONGTEXT',
  'JSON',
  'DATE',
  'DATETIME',
  'TIMESTAMP',
  'BLOB',
  'BOOLEAN'
]

function id(name: string): string {
  return '`' + name.replaceAll('`', '``') + '`'
}

function lit(val: string): string {
  return "'" + val.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'"
}

function colDefinition(c: DraftCol): string {
  const parts = [id(c.name.trim()), c.type.trim() || 'VARCHAR(255)']
  parts.push(c.nullable && !c.pk ? 'NULL' : 'NOT NULL')
  if (c.autoInc) parts.push('AUTO_INCREMENT')
  else if (c.defaultValue !== '') {
    const upper = c.defaultValue.trim().toUpperCase()
    if (upper === 'CURRENT_TIMESTAMP' || upper === 'NULL') parts.push(`DEFAULT ${upper}`)
    else parts.push(`DEFAULT ${lit(c.defaultValue)}`)
  }
  if (c.comment.trim()) parts.push(`COMMENT ${lit(c.comment.trim())}`)
  return parts.join(' ')
}

export default function TableDesigner({
  connectionId,
  database,
  table,
  onSaved,
  onClose
}: {
  connectionId: number
  database: string
  table?: string
  onSaved: (newTableName: string) => void
  onClose: () => void
}): React.JSX.Element {
  const isNew = !table
  const [tableName, setTableName] = useState(table ?? 'new_table')
  const [engine, setEngine] = useState('InnoDB')
  const [charset, setCharset] = useState('utf8mb4')
  const [comment, setComment] = useState('')
  const [cols, setCols] = useState<DraftCol[]>([
    {
      uid: 1,
      name: 'id',
      type: 'BIGINT',
      nullable: false,
      pk: true,
      autoInc: true,
      defaultValue: '',
      comment: '主键'
    },
    {
      uid: 2,
      name: 'name',
      type: 'VARCHAR(128)',
      nullable: false,
      pk: false,
      autoInc: false,
      defaultValue: '',
      comment: ''
    },
    {
      uid: 3,
      name: 'created_at',
      type: 'DATETIME',
      nullable: false,
      pk: false,
      autoInc: false,
      defaultValue: 'CURRENT_TIMESTAMP',
      comment: ''
    }
  ])
  const [origCols, setOrigCols] = useState<ColumnInfo[]>([])
  const [origComment, setOrigComment] = useState('')
  const [nextUid, setNextUid] = useState(10)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(!isNew)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!table) return
    let active = true
    window.navidog
      .tableDetail(connectionId, database, table)
      .then((detail) => {
        if (!active) return
        setTableName(detail.info.name)
        setEngine(detail.info.engine || 'InnoDB')
        setComment(detail.info.comment || '')
        setOrigComment(detail.info.comment || '')
        setOrigCols(detail.columns)
        setCols(
          detail.columns.map((c, idx) => ({
            uid: idx + 1,
            originalName: c.name,
            name: c.name,
            type: c.type,
            nullable: c.nullable,
            pk: c.key === 'PRI',
            autoInc: c.extra.toLowerCase().includes('auto_increment'),
            defaultValue: c.defaultValue ?? '',
            comment: c.comment
          }))
        )
        setNextUid(detail.columns.length + 10)
      })
      .catch((e) => active && setError(String(e)))
      .finally(() => active && setLoading(false))
    return () => {
      active = false
    }
  }, [connectionId, database, table])

  const previewSql = useMemo(() => {
    const valid = cols.filter((c) => c.name.trim())
    if (!tableName.trim() || !valid.length) return '-- 请至少填写表名和一列'

    if (isNew) {
      const lines = valid.map((c) => '  ' + colDefinition(c))
      const pks = valid.filter((c) => c.pk).map((c) => id(c.name.trim()))
      if (pks.length) lines.push(`  PRIMARY KEY (${pks.join(', ')})`)
      const tail = [
        `ENGINE=${engine}`,
        `DEFAULT CHARSET=${charset}`,
        ...(comment.trim() ? [`COMMENT=${lit(comment.trim())}`] : [])
      ].join(' ')
      return `CREATE TABLE ${id(database)}.${id(tableName.trim())} (\n${lines.join(',\n')}\n) ${tail};`
    }

    // Generate ALTER TABLE statements comparing against origCols
    const actions: string[] = []
    const origMap = new Map(origCols.map((c) => [c.name, c]))
    const keptOrig = new Set(valid.map((c) => c.originalName).filter(Boolean) as string[])

    // Drops
    for (const oc of origCols) {
      if (!keptOrig.has(oc.name)) {
        actions.push(`DROP COLUMN ${id(oc.name)}`)
      }
    }
    // Adds & Modifies
    for (const c of valid) {
      if (!c.originalName) {
        actions.push(`ADD COLUMN ${colDefinition(c)}`)
      } else {
        const oc = origMap.get(c.originalName)
        if (!oc) continue
        const changed =
          oc.name !== c.name.trim() ||
          oc.type.toLowerCase() !== c.type.trim().toLowerCase() ||
          oc.nullable !== (c.nullable && !c.pk) ||
          oc.extra.toLowerCase().includes('auto_increment') !== c.autoInc ||
          (oc.defaultValue ?? '') !== c.defaultValue ||
          oc.comment !== c.comment
        if (changed) {
          if (oc.name !== c.name.trim()) {
            actions.push(`CHANGE COLUMN ${id(oc.name)} ${colDefinition(c)}`)
          } else {
            actions.push(`MODIFY COLUMN ${colDefinition(c)}`)
          }
        }
      }
    }

    // Primary key changes
    const oldPks = origCols.filter((c) => c.key === 'PRI').map((c) => c.name)
    const newPks = valid.filter((c) => c.pk).map((c) => c.name.trim())
    if (oldPks.join(',') !== newPks.join(',')) {
      if (oldPks.length) actions.push('DROP PRIMARY KEY')
      if (newPks.length) actions.push(`ADD PRIMARY KEY (${newPks.map(id).join(', ')})`)
    }

    if (comment !== origComment) {
      actions.push(`COMMENT = ${lit(comment.trim())}`)
    }

    const stmts: string[] = []
    if (actions.length) {
      stmts.push(`ALTER TABLE ${id(database)}.${id(table!)} \n  ${actions.join(',\n  ')};`)
    }
    if (tableName.trim() !== table) {
      stmts.push(
        `RENAME TABLE ${id(database)}.${id(table!)} TO ${id(database)}.${id(tableName.trim())};`
      )
    }
    return stmts.length ? stmts.join('\n') : '-- 暂无结构修改'
  }, [cols, tableName, engine, charset, comment, isNew, origCols, origComment, database, table])

  function updateCol(uid: number, patch: Partial<DraftCol>): void {
    setCols((prev) => prev.map((c) => (c.uid === uid ? { ...c, ...patch } : c)))
  }

  function addCol(): void {
    const uid = nextUid
    setNextUid(uid + 1)
    setCols((prev) => [
      ...prev,
      {
        uid,
        name: `col_${prev.length + 1}`,
        type: 'VARCHAR(255)',
        nullable: true,
        pk: false,
        autoInc: false,
        defaultValue: '',
        comment: ''
      }
    ])
  }

  function removeCol(uid: number): void {
    setCols((prev) => prev.filter((c) => c.uid !== uid))
  }

  async function save(): Promise<void> {
    if (busy || previewSql.startsWith('--')) return
    setBusy(true)
    setError('')
    try {
      await window.navidog.execDdl(connectionId, database, previewSql)
      onSaved(tableName.trim())
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pane active">
      <div className="subbar">
        <button
          className="sb-btn primary"
          disabled={busy || loading || previewSql.startsWith('--')}
          onClick={save}
        >
          <Icon name="save" />
          {busy ? '保存中…' : '保存结构'}
        </button>
        <button className="sb-btn" disabled={busy || loading} onClick={addCol}>
          <Icon name="plus" />
          添加字段
        </button>
        <div className="tb-sep" />
        <label className="row2" style={{ fontSize: 12 }}>
          <span>表名</span>
          <input
            className="fbar-input"
            value={tableName}
            onChange={(e) => setTableName(e.target.value)}
            style={{ width: 150 }}
          />
        </label>
        {isNew && (
          <>
            <select
              className="dbsel"
              value={engine}
              onChange={(e) => setEngine(e.target.value)}
              aria-label="存储引擎"
            >
              <option value="InnoDB">InnoDB</option>
              <option value="MyISAM">MyISAM</option>
              <option value="MEMORY">MEMORY</option>
            </select>
            <select
              className="dbsel"
              value={charset}
              onChange={(e) => setCharset(e.target.value)}
              aria-label="字符集"
            >
              <option value="utf8mb4">utf8mb4</option>
              <option value="utf8mb3">utf8mb3</option>
              <option value="latin1">latin1</option>
            </select>
          </>
        )}
        <label className="row2" style={{ fontSize: 12, marginLeft: 6 }}>
          <span>注释</span>
          <input
            className="fbar-input"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="表注释"
            style={{ width: 150 }}
          />
        </label>
        <span className="tb-spacer" />
        <button className="sb-btn" onClick={onClose}>
          关闭
        </button>
      </div>

      {error && (
        <div className="error-bar" role="alert">
          {error}
          <button onClick={() => setError('')}>关闭</button>
        </div>
      )}

      {loading ? (
        <div className="empty">正在读取表结构…</div>
      ) : (
        <>
          <div className="designer-grid">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 34 }}>#</th>
                  <th style={{ width: 170 }}>字段名</th>
                  <th style={{ width: 160 }}>类型</th>
                  <th style={{ width: 58 }}>允许空</th>
                  <th style={{ width: 46 }}>主键</th>
                  <th style={{ width: 46 }}>自增</th>
                  <th style={{ width: 150 }}>默认值</th>
                  <th style={{ width: 200 }}>注释</th>
                  <th style={{ width: 52 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {cols.map((c, idx) => (
                  <tr key={c.uid}>
                    <td className="rowno">{idx + 1}</td>
                    <td>
                      <input
                        value={c.name}
                        onChange={(e) => updateCol(c.uid, { name: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        list="mysql-types"
                        value={c.type}
                        onChange={(e) => updateCol(c.uid, { type: e.target.value })}
                      />
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={c.nullable && !c.pk}
                        disabled={c.pk}
                        onChange={(e) => updateCol(c.uid, { nullable: e.target.checked })}
                      />
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={c.pk}
                        onChange={(e) =>
                          updateCol(c.uid, {
                            pk: e.target.checked,
                            nullable: e.target.checked ? false : c.nullable
                          })
                        }
                      />
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={c.autoInc}
                        onChange={(e) => updateCol(c.uid, { autoInc: e.target.checked })}
                      />
                    </td>
                    <td>
                      <input
                        value={c.defaultValue}
                        disabled={c.autoInc}
                        placeholder="无"
                        onChange={(e) => updateCol(c.uid, { defaultValue: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        value={c.comment}
                        onChange={(e) => updateCol(c.uid, { comment: e.target.value })}
                      />
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <button
                        className="icon-btn"
                        aria-label="删除字段"
                        disabled={cols.length <= 1}
                        onClick={() => removeCol(c.uid)}
                      >
                        <Icon name="trash" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <datalist id="mysql-types">
              {COMMON_TYPES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>

          <div className="designer-preview">
            <div
              className="hd-bar"
              style={{
                padding: '4px 12px',
                fontSize: 11.5,
                color: 'var(--text2)',
                background: 'var(--toolbar)',
                borderBottom: '1px solid var(--line)'
              }}
            >
              SQL 预览
            </div>
            <pre>{previewSql}</pre>
          </div>
        </>
      )}
    </div>
  )
}
