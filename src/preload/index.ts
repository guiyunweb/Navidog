import { contextBridge, ipcRenderer } from 'electron'
import type { NavidogApi, Reply, Request } from '../shared/api'

async function invoke<T>(request: Request): Promise<T> {
  const reply: Reply = await ipcRenderer.invoke('database', request)
  if ('error' in reply) throw new Error(reply.error)
  return reply.value as T
}

const api: NavidogApi = {
  isMac: process.platform === 'darwin',
  canSavePassword: () => ipcRenderer.invoke('can-save-password'),
  chooseFile: (options) => ipcRenderer.invoke('choose-file', options),
  chooseSaveFile: (options) => ipcRenderer.invoke('choose-save-file', options),
  revealFile: (path) => ipcRenderer.invoke('reveal-file', path),
  readTextFile: (path) => ipcRenderer.invoke('read-text-file', path),
  writeTextFile: (path, content) => ipcRenderer.invoke('write-text-file', path, content),
  connections: () => invoke({ action: 'connections' }),
  testMysql: (options, password, sshSecret) =>
    invoke({ action: 'testMysql', options, password, sshSecret }),
  addMysql: (name, options, password, sshSecret) =>
    invoke({ action: 'addMysql', name, options, password, sshSecret }),
  updateMysql: (id, name, options, password, sshSecret) =>
    invoke({ action: 'updateMysql', id, name, options, password, sshSecret }),
  deleteConnection: (id) => invoke({ action: 'deleteConnection', id }),
  openConnection: (id) => invoke({ action: 'openConnection', id }),
  connectionInfo: (id) => invoke({ action: 'connectionInfo', id }),
  databaseInfo: (id, database) => invoke({ action: 'databaseInfo', id, database }),
  disconnect: (id) => invoke({ action: 'disconnect', id }),
  unlock: (id, password, sshSecret) => invoke({ action: 'unlock', id, password, sshSecret }),
  currentDatabase: (id) => invoke({ action: 'currentDatabase', id }),
  cancel: (id) => invoke({ action: 'cancel', id }),
  listDatabases: (id) => invoke({ action: 'listDatabases', id }),
  listTables: (id, database) => invoke({ action: 'listTables', id, database }),
  listObjects: (id, kind, database) => invoke({ action: 'listObjects', id, kind, database }),
  tableDetail: (id, database, table) => invoke({ action: 'tableDetail', id, database, table }),
  objectDdl: (id, kind, name, database) =>
    invoke({ action: 'objectDdl', id, kind, name, database }),
  schemaSummary: (id, database) => invoke({ action: 'schemaSummary', id, database }),
  erModel: (id, database) => invoke({ action: 'erModel', id, database }),
  openTable: (id, table, database) => invoke({ action: 'openTable', id, table, database }),
  tableData: (query) => invoke({ action: 'tableData', query }),
  applyTableChanges: (id, database, table, changes) =>
    invoke({ action: 'applyTableChanges', id, database, table, changes }),
  txAction: (id, op) => invoke({ action: 'txAction', id, op }),
  execDdl: (id, database, sql) => invoke({ action: 'execDdl', id, database, sql }),
  query: (id, sql, options) => invoke({ action: 'query', id, sql, profile: options?.profile }),
  explain: (id, sql) => invoke({ action: 'explain', id, sql }),
  history: (filter) => invoke({ action: 'history', filter }),
  exportHistory: (filter, format) => invoke({ action: 'exportHistory', filter, format }),
  exportData: (request) => invoke({ action: 'exportData', request }),
  previewImport: (filePath, format, delimiter) =>
    invoke({ action: 'previewImport', filePath, format, delimiter }),
  runImport: (request) => invoke({ action: 'runImport', request }),
  savedQueries: () => invoke({ action: 'savedQueries' }),
  saveQuery: (query) => invoke({ action: 'saveQuery', query }),
  deleteSavedQuery: (id) => invoke({ action: 'deleteSavedQuery', id }),
  backups: (connectionId) => invoke({ action: 'backups', connectionId }),
  createBackup: (id, database, name) => invoke({ action: 'createBackup', id, database, name }),
  restoreBackup: (backupId) => invoke({ action: 'restoreBackup', backupId }),
  deleteBackup: (backupId) => invoke({ action: 'deleteBackup', backupId }),
  autoJobs: () => invoke({ action: 'autoJobs' }),
  saveAutoJob: (job) => invoke({ action: 'saveAutoJob', job }),
  deleteAutoJob: (id) => invoke({ action: 'deleteAutoJob', id }),
  runAutoJob: (id) => invoke({ action: 'runAutoJob', id })
}

contextBridge.exposeInMainWorld('navidog', api)
