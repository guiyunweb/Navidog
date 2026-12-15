import type { QueryResult } from '../../../shared/api'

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

export function Results({ result }: { result: QueryResult }): React.JSX.Element {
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
        <span>只读结果</span>
      </div>
    </>
  )
}
