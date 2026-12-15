import { app, BrowserWindow } from 'electron'
import { join, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { runSelftest } from './selftest'
import { startBridge } from './bridge'

const selftest = process.env.NAVIDOG_SELFTEST === '1'
if (process.env.NAVIDOG_DATA_DIR) {
  const directory = resolve(process.env.NAVIDOG_DATA_DIR)
  mkdirSync(directory, { recursive: true })
  app.setPath('userData', directory)
}

async function createWindow(): Promise<BrowserWindow> {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 860,
    minHeight: 540,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  if (!selftest && !app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    await win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    await win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

let closeWorker: (() => Promise<void>) | undefined
let quitting = false

// Let the database worker close MySQL sessions and SQLite files before quitting.
app.on('before-quit', (event) => {
  if (!closeWorker || quitting) return
  event.preventDefault()
  quitting = true
  void closeWorker().finally(() => app.quit())
})

app
  .whenReady()
  .then(async () => {
    closeWorker = startBridge(app.getPath('userData'), selftest)
    const win = await createWindow()
    if (selftest) {
      const report = await runSelftest(win, app.getPath('userData'))
      await closeWorker()
      console.log(JSON.stringify(report))
      app.exit(0)
      return
    }
    app.on('activate', () => {
      if (!BrowserWindow.getAllWindows().length) void createWindow()
    })
  })
  .catch((error) => {
    if (selftest) console.log(JSON.stringify({ ok: false, error: error.message }))
    else console.error(error)
    app.exit(1)
  })

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
