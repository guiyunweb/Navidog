export interface MysqlOptions {
  host: string
  port: number
  user: string
  database: string
  ssl: boolean
  verifyCertificate: boolean
}

export interface Connection {
  id: number
  name: string
  path: string
  mysql?: MysqlOptions
  needsPassword?: boolean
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
  /** rowCount stops at the display limit + 1: the table has more rows than shown. */
  capped?: boolean
}

export interface HistoryEntry {
  id: number
  time: string
  connection: string
  database: string
  source: '查询编辑器' | '对象浏览' | '打开表' | '连接'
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
  canSavePassword(): Promise<boolean>
  addMysql(name: string, options: MysqlOptions, password: string): Promise<Connection>
  unlock(id: number, password: string): Promise<Connection>
  currentDatabase(id: number): Promise<string>
  cancel(id: number): Promise<void>
  listDatabases(id: number): Promise<string[]>
  listTables(id: number, database?: string): Promise<TableInfo[]>
  query(id: number, sql: string): Promise<QueryResult>
  openTable(id: number, table: string, database?: string): Promise<QueryResult>
  history(filter?: HistoryFilter): Promise<HistoryEntry[]>
  exportHistory(filter?: HistoryFilter): Promise<string | null>
}

export type Request =
  | { action: 'connections' }
  | { action: 'addConnection'; name: string; path: string }
  | { action: 'addMysql'; name: string; options: MysqlOptions; password: string }
  | { action: 'unlock'; id: number; password: string }
  | { action: 'listDatabases' | 'currentDatabase' | 'cancel'; id: number }
  | { action: 'listTables'; id: number; database?: string }
  | { action: 'query'; id: number; sql: string }
  | { action: 'openTable'; id: number; table: string; database?: string }
  | { action: 'history' | 'exportHistory'; filter?: HistoryFilter }

export type Reply = { value: unknown } | { error: string }
