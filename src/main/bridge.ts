import { dialog, ipcMain, utilityProcess } from 'electron'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import type { Reply, Request } from '../shared/api'
import workerPath from './worker?modulePath'

export function startBridge(directory: string, selftest: boolean): void {
  const worker = utilityProcess.fork(workerPath, [directory], { serviceName: 'Navidog SQLite' })
  const pending = new Map<number, (reply: Reply) => void>()
  let seq = 0
  let exited = false

  worker.on('message', ({ seq, reply }) => {
    pending.get(seq)?.(reply)
    pending.delete(seq)
  })
  worker.on('exit', () => {
    exited = true
    for (const resolve of pending.values()) resolve({ error: '数据库进程已退出' })
    pending.clear()
  })

  function forward(request: Request): Promise<Reply> {
    if (exited) return Promise.resolve({ error: '数据库进程已退出' })
    return new Promise((resolve) => {
      pending.set(++seq, resolve)
      worker.postMessage({ seq, request })
    })
  }

  ipcMain.handle('database', async (_, request: Request): Promise<Reply> => {
    if (request.action !== 'exportHistory') return forward(request)
    const path = selftest
      ? join(directory, 'history.sql')
      : (
          await dialog.showSaveDialog({
            defaultPath: 'Navidog.sql',
            filters: [{ name: 'SQL', extensions: ['sql'] }]
          })
        ).filePath
    if (!path) return { value: null }
    const reply = await forward(request)
    if ('error' in reply) return reply
    await writeFile(path, String(reply.value), 'utf8')
    return { value: path }
  })

  ipcMain.handle('sqlite-file', async (_, create: boolean) => {
    if (create)
      return (await dialog.showSaveDialog({ defaultPath: 'database.db' })).filePath || null
    return (await dialog.showOpenDialog({ properties: ['openFile'] })).filePaths[0] ?? null
  })
}
