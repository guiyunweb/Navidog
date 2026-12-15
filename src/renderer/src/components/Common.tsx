import { useEffect } from 'react'
import type { QueryResult, StatementResult } from '../../../shared/api'

export function Icon({ name, className }: { name: string; className?: string }): React.JSX.Element {
  return (
    <svg aria-hidden="true" className={className}>
      <use href={`#i-${name}`} />
    </svg>
  )
}

export function Search({
  label,
  value,
  change,
  style = 'mini-search'
}: {
  label: string
  value: string
  change: (value: string) => void
  style?: string
}): React.JSX.Element {
  return (
    <label className={style}>
      <Icon name="search" />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => change(event.target.value)}
      />
    </label>
  )
}

export function Results({
  result,
  onExport,
  onChart
}: {
  result: QueryResult | StatementResult
  onExport?: () => void
  onChart?: () => void
}): React.JSX.Element {
  return (
    <>
      <div className="gridwrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              {result.columns.map((name, i) => (
                <th key={i}>{name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, i) => (
              <tr key={i}>
                <td className="rowno">{i + 1}</td>
                {row.map((cell, j) => (
                  <td
                    key={j}
                    title={String(cell ?? 'NULL')}
                    className={cell === null ? 'null' : typeof cell === 'number' ? 'num' : ''}
                  >
                    {cell ?? 'NULL'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="botbar">
        <span>
          {result.capped ? `${result.rows.length}+` : result.rowCount} 行
          {result.rowCount > result.rows.length ? '（显示前 1000 行）' : ''}
        </span>
        <span>用时 {result.ms} ms</span>
        <span className="spacer" />
        <span>只读结果</span>
        {onChart && result.columns.length >= 2 && result.rows.length > 0 && (
          <button className="sb-btn" onClick={onChart}>
            <Icon name="chart" />
            图表
          </button>
        )}
        {onExport && (
          <button className="sb-btn" onClick={onExport}>
            <Icon name="export" />
            导出结果
          </button>
        )}
      </div>
    </>
  )
}

export interface MenuItem {
  label?: string
  shortcut?: string
  danger?: boolean
  disabled?: boolean
  separator?: boolean
  onClick?: () => void
}

export function ContextMenu({
  x,
  y,
  items,
  close
}: {
  x: number
  y: number
  items: MenuItem[]
  close: () => void
}): React.JSX.Element {
  useEffect(() => {
    const dismiss = (): void => close()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('click', dismiss)
    window.addEventListener('contextmenu', dismiss)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', dismiss)
      window.removeEventListener('contextmenu', dismiss)
      window.removeEventListener('keydown', onKey)
    }
  }, [close])

  const left = Math.min(x, window.innerWidth - 210)
  const top = Math.min(y, window.innerHeight - items.length * 26 - 20)

  return (
    <div
      className="ctx-menu"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
      onClick={(e) => e.stopPropagation()}
    >
      {items.map((item, i) =>
        item.separator ? (
          <hr key={i} />
        ) : (
          <button
            key={i}
            className={item.danger ? 'danger' : ''}
            disabled={item.disabled}
            onClick={() => {
              close()
              item.onClick?.()
            }}
          >
            <span>{item.label}</span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>
        )
      )}
    </div>
  )
}
