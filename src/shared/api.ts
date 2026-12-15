export type ConnectionColor = '' | 'red' | 'orange' | 'green' | 'blue' | 'purple'

export interface SshOptions {
  enabled: boolean
  host: string
  port: number
  user: string
  authType: 'password' | 'key'
  privateKeyPath?: string
}

export interface MysqlOptions {
  host: string
  port: number
  user: string
  database: string
  ssl: boolean
  verifyCertificate: boolean
  caPath?: string
  connectTimeout?: number
  group?: string
  color?: ConnectionColor
  ssh?: SshOptions
}

export interface Connection {
  id: number
  name: string
  mysql: MysqlOptions
  needsPassword: boolean
  needsSshSecret?: boolean
  connected?: boolean
}

export interface ConnectionRuntimeInfo {
  connected: boolean
  version: string
  sessions: number
}

export interface DatabaseInfo {
  name: string
  charset: string
  collation: string
}

export interface TestConnectionResult {
  version: string
  ms: number
}

export type ObjectKind = 'table' | 'view' | 'function' | 'procedure' | 'trigger' | 'event' | 'user'

export interface TableInfo {
  name: string
  engine: string
  rows: number
  dataLength: number
  createTime: string
  updateTime: string
  collation: string
  comment: string
  ddl: string
}

export interface ObjectItem {
  name: string
  kind: ObjectKind
  extra: string
  comment: string
  created: string
  ddl: string
}

export interface ColumnInfo {
  name: string
  type: string
  nullable: boolean
  key: 'PRI' | 'UNI' | 'MUL' | ''
  defaultValue: string | null
  extra: string
  comment: string
}

export interface IndexInfo {
  name: string
  columns: string[]
  unique: boolean
  type: string
}

export interface ForeignKeyInfo {
  name: string
  column: string
  refTable: string
  refColumn: string
  onUpdate: string
  onDelete: string
}

export interface TableDetail {
  info: TableInfo
  columns: ColumnInfo[]
  indexes: IndexInfo[]
  foreignKeys: ForeignKeyInfo[]
  referencedBy: ForeignKeyInfo[]
  triggers: ObjectItem[]
  ddl: string
}

export type Cell = number | string | null

export interface StatementResult {
  sql: string
  columns: string[]
  rows: Cell[][]
  rowCount: number
  ms: number
  capped?: boolean
  info?: string
}

export interface QueryResult {
  columns: string[]
  rows: Cell[][]
  rowCount: number
  ms: number
  /** rowCount stops at the display limit + 1: the table has more rows than shown. */
  capped?: boolean
  results?: StatementResult[]
  inTransaction?: boolean
  reconnected?: boolean
  profile?: StatementResult
}

export type FilterOp = '=' | '!=' | '>' | '>=' | '<' | '<=' | 'LIKE' | 'IS NULL' | 'IS NOT NULL'

export interface TableFilter {
  column: string
  op: FilterOp
  value: string
}

export interface TableSort {
  column: string
  dir: 'ASC' | 'DESC'
}

export interface TableDataQuery {
  id: number
  database: string
  table: string
  page: number
  pageSize: number
  filters?: TableFilter[]
  sort?: TableSort
}

export interface TableDataResult {
  columns: ColumnInfo[]
  rows: Cell[][]
  total: number
  page: number
  pageSize: number
  ms: number
  sql: string
  inTransaction: boolean
}

export interface RowUpdate {
  keys: Record<string, Cell>
  changes: Record<string, Cell>
}

export interface TableChanges {
  inserts: Record<string, Cell>[]
  updates: RowUpdate[]
  deletes: Record<string, Cell>[]
}

export type SchemaSummary = Record<string, string[]>

export interface ErTable {
  name: string
  comment: string
  columns: ColumnInfo[]
}

export interface ErRelation {
  name: string
  fromTable: string
  fromColumn: string
  toTable: string
  toColumn: string
}

export interface ErModel {
  database: string
  tables: ErTable[]
  relations: ErRelation[]
}

export type HistorySource =
  | '查询编辑器'
  | '对象浏览'
  | '打开表'
  | '数据编辑'
  | '结构变更'
  | '导入导出'
  | '备份还原'
  | '自动运行'
  | '连接'

export type HistoryCategory = 'all' | 'read' | 'write' | 'ddl' | 'error'
export type HistoryRange = 'all' | 'today' | '7d' | '30d'

export interface HistoryEntry {
  id: number
  time: string
  connection: string
  database: string
  source: HistorySource
  sql: string
  ms: number
  rowCount: number
  success: boolean
  error: string | null
  noBackslash?: boolean
}

export interface HistoryFilter {
  search?: string
  success?: boolean
  connection?: string
  category?: HistoryCategory
  range?: HistoryRange
}

export type ExportFormat = 'xlsx' | 'csv' | 'sql' | 'json'

export interface ExportRequest {
  mode: 'table' | 'database' | 'result' | 'history'
  format: ExportFormat
  filePath?: string
  includeHeaders?: boolean
  bom?: boolean
  includeStructure?: boolean
  includeData?: boolean
  reveal?: boolean
  id?: number
  database?: string
  table?: string
  filters?: TableFilter[]
  sort?: TableSort
  columns?: string[]
  rows?: Cell[][]
  historyFilter?: HistoryFilter
}

export interface ExportResult {
  filePath: string
  rows: number
  bytes: number
}

export interface ImportPreview {
  format: 'csv' | 'json' | 'sql'
  headers: string[]
  sampleRows: string[][]
  totalRows: number
}

export interface ImportRequest {
  id: number
  database: string
  table?: string
  format: 'csv' | 'json' | 'sql'
  filePath: string
  skipHeader?: boolean
  delimiter?: string
  columnMap?: Record<string, string>
}

export interface ImportResult {
  imported: number
  failed: number
  ms: number
  message: string
}

export interface SavedQuery {
  id: number
  name: string
  connectionId: number | null
  database: string
  sql: string
  updatedAt: string
}

export interface BackupRecord {
  id: number
  name: string
  connectionId: number
  connectionName: string
  database: string
  filePath: string
  size: number
  createdAt: string
}

export interface AutoJob {
  id: number
  name: string
  connectionId: number
  database: string
  kind: 'query' | 'backup'
  sql: string
  intervalMinutes: number
  enabled: boolean
  lastRunAt: string | null
  lastStatus: 'ok' | 'error' | null
  lastMessage: string | null
}

export interface NavidogApi {
  isMac: boolean
  canSavePassword(): Promise<boolean>
  chooseFile(options?: {
    title?: string
    filters?: { name: string; extensions: string[] }[]
  }): Promise<string | null>
  chooseSaveFile(options?: {
    title?: string
    defaultPath?: string
    filters?: { name: string; extensions: string[] }[]
  }): Promise<string | null>
  revealFile(path: string): Promise<void>
  readTextFile(path: string): Promise<string>
  writeTextFile(path: string, content: string): Promise<void>
  connections(): Promise<Connection[]>
  testMysql(
    options: MysqlOptions,
    password: string,
    sshSecret?: string
  ): Promise<TestConnectionResult>
  addMysql(
    name: string,
    options: MysqlOptions,
    password: string,
    sshSecret?: string
  ): Promise<Connection>
  updateMysql(
    id: number,
    name: string,
    options: MysqlOptions,
    password?: string,
    sshSecret?: string
  ): Promise<Connection>
  deleteConnection(id: number): Promise<void>
  openConnection(id: number): Promise<ConnectionRuntimeInfo>
  connectionInfo(id: number): Promise<ConnectionRuntimeInfo>
  databaseInfo(id: number, database: string): Promise<DatabaseInfo>
  disconnect(id: number): Promise<void>
  unlock(id: number, password: string, sshSecret?: string): Promise<Connection>
  currentDatabase(id: number): Promise<string>
  cancel(id: number): Promise<void>
  listDatabases(id: number): Promise<string[]>
  listTables(id: number, database?: string): Promise<TableInfo[]>
  listObjects(id: number, kind: ObjectKind, database?: string): Promise<ObjectItem[]>
  tableDetail(id: number, database: string, table: string): Promise<TableDetail>
  objectDdl(id: number, kind: ObjectKind, name: string, database?: string): Promise<string>
  schemaSummary(id: number, database?: string): Promise<SchemaSummary>
  erModel(id: number, database: string): Promise<ErModel>
  openTable(id: number, table: string, database?: string): Promise<QueryResult>
  tableData(query: TableDataQuery): Promise<TableDataResult>
  applyTableChanges(
    id: number,
    database: string,
    table: string,
    changes: TableChanges
  ): Promise<{ affected: number; ms: number }>
  txAction(id: number, op: 'begin' | 'commit' | 'rollback'): Promise<{ inTransaction: boolean }>
  execDdl(id: number, database: string, sql: string): Promise<QueryResult>
  query(id: number, sql: string, options?: { profile?: boolean }): Promise<QueryResult>
  explain(id: number, sql: string): Promise<QueryResult>
  history(filter?: HistoryFilter): Promise<HistoryEntry[]>
  exportHistory(filter?: HistoryFilter, format?: 'sql' | 'xlsx'): Promise<string | null>
  exportData(request: ExportRequest): Promise<ExportResult | null>
  previewImport(
    filePath: string,
    format: 'csv' | 'json' | 'sql',
    delimiter?: string
  ): Promise<ImportPreview>
  runImport(request: ImportRequest): Promise<ImportResult>
  savedQueries(): Promise<SavedQuery[]>
  saveQuery(query: Omit<SavedQuery, 'id' | 'updatedAt'> & { id?: number }): Promise<SavedQuery>
  deleteSavedQuery(id: number): Promise<void>
  backups(connectionId?: number): Promise<BackupRecord[]>
  createBackup(id: number, database: string, name?: string): Promise<BackupRecord>
  restoreBackup(backupId: number): Promise<{ executed: number; ms: number }>
  deleteBackup(backupId: number): Promise<void>
  autoJobs(): Promise<AutoJob[]>
  saveAutoJob(
    job: Omit<AutoJob, 'id' | 'lastRunAt' | 'lastStatus' | 'lastMessage'> & { id?: number }
  ): Promise<AutoJob>
  deleteAutoJob(id: number): Promise<void>
  runAutoJob(id: number): Promise<AutoJob>
}

export type Request =
  | { action: 'connections' }
  | { action: 'testMysql'; options: MysqlOptions; password: string; sshSecret?: string }
  | {
      action: 'addMysql'
      name: string
      options: MysqlOptions
      password: string
      sshSecret?: string
    }
  | {
      action: 'updateMysql'
      id: number
      name: string
      options: MysqlOptions
      password?: string
      sshSecret?: string
    }
  | { action: 'deleteConnection' | 'disconnect' | 'openConnection' | 'connectionInfo'; id: number }
  | { action: 'databaseInfo'; id: number; database: string }
  | { action: 'unlock'; id: number; password: string; sshSecret?: string }
  | { action: 'listDatabases' | 'currentDatabase' | 'cancel'; id: number }
  | { action: 'listTables' | 'schemaSummary'; id: number; database?: string }
  | { action: 'listObjects'; id: number; kind: ObjectKind; database?: string }
  | { action: 'tableDetail'; id: number; database: string; table: string }
  | { action: 'objectDdl'; id: number; kind: ObjectKind; name: string; database?: string }
  | { action: 'erModel'; id: number; database: string }
  | { action: 'openTable'; id: number; table: string; database?: string }
  | { action: 'tableData'; query: TableDataQuery }
  | {
      action: 'applyTableChanges'
      id: number
      database: string
      table: string
      changes: TableChanges
    }
  | { action: 'txAction'; id: number; op: 'begin' | 'commit' | 'rollback' }
  | { action: 'execDdl'; id: number; database: string; sql: string }
  | { action: 'query'; id: number; sql: string; profile?: boolean }
  | { action: 'explain'; id: number; sql: string }
  | { action: 'history'; filter?: HistoryFilter }
  | { action: 'exportHistory'; filter?: HistoryFilter; format?: 'sql' | 'xlsx' }
  | { action: 'exportData'; request: ExportRequest }
  | {
      action: 'previewImport'
      filePath: string
      format: 'csv' | 'json' | 'sql'
      delimiter?: string
    }
  | { action: 'runImport'; request: ImportRequest }
  | { action: 'savedQueries' }
  | { action: 'saveQuery'; query: Omit<SavedQuery, 'id' | 'updatedAt'> & { id?: number } }
  | { action: 'deleteSavedQuery'; id: number }
  | { action: 'backups'; connectionId?: number }
  | { action: 'createBackup'; id: number; database: string; name?: string }
  | { action: 'restoreBackup'; backupId: number }
  | { action: 'deleteBackup'; backupId: number }
  | { action: 'autoJobs' }
  | {
      action: 'saveAutoJob'
      job: Omit<AutoJob, 'id' | 'lastRunAt' | 'lastStatus' | 'lastMessage'> & { id?: number }
    }
  | { action: 'deleteAutoJob' | 'runAutoJob'; id: number }

export type Reply = { value: unknown } | { error: string }
