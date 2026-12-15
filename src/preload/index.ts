import { contextBridge, ipcRenderer } from 'electron'
import type { NavidogApi, Reply, Request } from '../shared/api'

async function invoke<T>(request: Request): Promise<T> {
  const reply: Reply = await ipcRenderer.invoke('database', request)
  if ('error' in reply) throw new Error(reply.error)
  return reply.value as T
}

const api: NavidogApi = {
  isMac: process.platform === 'darwin',
  chooseFile: (create) => ipcRenderer.invoke('sqlite-file', create),
  connections: () => invoke({ action: 'connections' }),
  addConnection: (name, path) => invoke({ action: 'addConnection', name, path }),
  canSavePassword: () => ipcRenderer.invoke('can-save-password'),
  addMysql: (name, options, password) => invoke({ action: 'addMysql', name, options, password }),
  unlock: (id, password) => invoke({ action: 'unlock', id, password }),
  currentDatabase: (id) => invoke({ action: 'currentDatabase', id }),
  cancel: (id) => invoke({ action: 'cancel', id }),
  listDatabases: (id) => invoke({ action: 'listDatabases', id }),
  listTables: (id, database) => invoke({ action: 'listTables', id, database }),
  openTable: (id, table, database) => invoke({ action: 'openTable', id, table, database }),
  query: (id, sql) => invoke({ action: 'query', id, sql }),
  history: (filter) => invoke({ action: 'history', filter }),
  exportHistory: (filter) => invoke({ action: 'exportHistory', filter })
}

contextBridge.exposeInMainWorld('navidog', api)
