export interface Connection {
  id: number
  name: string
  path: string
}

export interface TableInfo {
  name: string
  ddl: string
}

export type Cell = number | string | null

export interface QueryResult {
  columns: string[]
  rows: Cell[][]
  rowCount: number
  ms: number
}

export interface HistoryEntry {
  id: number
  time: string
  connection: string
  database: string
  source: '查询编辑器' | '对象浏览' | '打开表'
  sql: string
  ms: number
  rowCount: number
  success: boolean
  error: string | null
}

export interface HistoryFilter {
  search?: string
  success?: boolean
  connection?: string
}

export interface NavidogApi {
  isMac: boolean
  chooseFile(create: boolean): Promise<string | null>
  connections(): Promise<Connection[]>
  addConnection(name: string, path: string): Promise<Connection>
  listDatabases(id: number): Promise<string[]>
  listTables(id: number): Promise<TableInfo[]>
  query(id: number, sql: string): Promise<QueryResult>
  openTable(id: number, table: string): Promise<QueryResult>
  history(filter?: HistoryFilter): Promise<HistoryEntry[]>
  exportHistory(filter?: HistoryFilter): Promise<string | null>
}

export type Request =
  | { action: 'connections' }
  | { action: 'addConnection'; name: string; path: string }
  | { action: 'listDatabases' | 'listTables'; id: number }
  | { action: 'query'; id: number; sql: string }
  | { action: 'openTable'; id: number; table: string }
  | { action: 'history' | 'exportHistory'; filter?: HistoryFilter }

export type Reply = { value: unknown } | { error: string }
