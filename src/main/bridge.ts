import { dialog, ipcMain, safeStorage, shell, utilityProcess } from 'electron'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import type { ExportFormat, Reply, Request } from '../shared/api'
import { canSavePassword, credentials } from './credentials'
import workerPath from './worker?modulePath'

const formatFilters: Record<ExportFormat, { name: string; extensions: string[] }[]> = {
  xlsx: [{ name: 'Excel', extensions: ['xlsx'] }],
  csv: [{ name: 'CSV', extensions: ['csv'] }],
  sql: [{ name: 'SQL', extensions: ['sql'] }],
  json: [{ name: 'JSON', extensions: ['json'] }]
}

// Returns a function that asks the worker to close its databases and waits for it to exit.
export function startBridge(directory: string, selftest: boolean): () => Promise<void> {
  const worker = utilityProcess.fork(workerPath, [directory], { serviceName: 'Navidog Database' })
  const pending = new Map<number, (reply: Reply) => void>()
  let seq = 0
  let exited = false

  const vault = credentials(safeStorage)
  ipcMain.handle('can-save-password', () => canSavePassword(safeStorage))
  worker.on('message', async ({ seq, reply, credential }) => {
    if (credential) {
      try {
        worker.postMessage({ credentialId: seq, value: await vault(credential) })
      } catch {
        worker.postMessage({ credentialId: seq, error: '系统密码存储操作失败' })
      }
      return
    }
    pending.get(seq)?.(reply)
    pending.delete(seq)
  })
  const exit = new Promise<void>((resolve) => worker.once('exit', () => resolve()))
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
    if (request.action === 'exportHistory') {
      const ext = request.format === 'xlsx' ? 'xlsx' : 'sql'
      const path = selftest
        ? join(directory, `history.${ext}`)
        : (
            await dialog.showSaveDialog({
              defaultPath: `Navidog-history.${ext}`,
              filters: formatFilters[ext]
            })
          ).filePath
      if (!path) return { value: null }
      const reply = await forward(request)
      if ('error' in reply) return reply
      if (ext === 'xlsx') {
        await writeFile(path, Buffer.from(String(reply.value), 'base64'))
      } else {
        await writeFile(path, String(reply.value), 'utf8')
      }
      return { value: path }
    }

    if (request.action === 'exportData') {
      const req = request.request
      let filePath = req.filePath
      if (!filePath) {
        const ext = req.format
        const baseName = req.table || req.database || 'Navidog-export'
        filePath = selftest
          ? join(directory, `${baseName}.${ext}`)
          : (
              await dialog.showSaveDialog({
                defaultPath: `${baseName}.${ext}`,
                filters: formatFilters[ext]
              })
            ).filePath
      }
      if (!filePath) return { value: null }
      const reply = await forward({ action: 'exportData', request: { ...req, filePath } })
      if (!('error' in reply) && req.reveal && !selftest) {
        shell.showItemInFolder(filePath)
      }
      return reply
    }

    return forward(request)
  })

  ipcMain.handle(
    'choose-file',
    async (_, options?: { title?: string; filters?: { name: string; extensions: string[] }[] }) => {
      const res = await dialog.showOpenDialog({
        title: options?.title,
        filters: options?.filters,
        properties: ['openFile']
      })
      return res.filePaths[0] ?? null
    }
  )

  ipcMain.handle(
    'choose-save-file',
    async (
      _,
      options?: {
        title?: string
        defaultPath?: string
        filters?: { name: string; extensions: string[] }[]
      }
    ) => {
      const res = await dialog.showSaveDialog({
        title: options?.title,
        defaultPath: options?.defaultPath,
        filters: options?.filters
      })
      return res.filePath || null
    }
  )

  ipcMain.handle('reveal-file', (_, path: string) => {
    if (path) shell.showItemInFolder(path)
  })

  ipcMain.handle('read-text-file', (_, path: string) => readFile(path, 'utf8'))

  ipcMain.handle('write-text-file', (_, path: string, content: string) =>
    writeFile(path, content, 'utf8')
  )

  return async () => {
    if (exited) return
    worker.postMessage({ close: true })
    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000))
    if (!(await Promise.race([exit.then(() => true), timeout]))) worker.kill()
  }
}
