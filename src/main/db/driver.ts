import type { QueryResult, TableInfo } from '../../shared/api'

export interface Driver {
  connect(): void
  listDatabases(): string[]
  listTables(): TableInfo[]
  query(sql: string): QueryResult
  close(): void
}
