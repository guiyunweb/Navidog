import type { HistoryEntry, QueryResult, TableInfo } from '../../shared/api'

export interface Driver {
  connect(): Promise<void>
  listDatabases(): Promise<string[]>
  readonly database: string
  /** The connection cannot recover by itself; open a new driver next time. */
  readonly broken?: boolean
  cancel?(): Promise<void>
  listTables(database?: string): Promise<TableInfo[]>
  openTable(table: string, database?: string): Promise<QueryResult>
  query(sql: string): Promise<QueryResult>
  close(): Promise<void>
}

export type Log = (entry: Omit<HistoryEntry, 'id'>) => void

export function timestamp(): string {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
}
