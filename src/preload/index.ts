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
  listDatabases: (id) => invoke({ action: 'listDatabases', id }),
  listTables: (id) => invoke({ action: 'listTables', id }),
  openTable: (id, table) => invoke({ action: 'openTable', id, table }),
  query: (id, sql) => invoke({ action: 'query', id, sql }),
  history: (filter) => invoke({ action: 'history', filter }),
  exportHistory: (filter) => invoke({ action: 'exportHistory', filter })
}

contextBridge.exposeInMainWorld('navidog', api)
