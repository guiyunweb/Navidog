import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import electron from 'electron'

const directory = mkdtempSync(join(resolve('out'), 'navidog-selftest-'))
const env = { ...process.env, NAVIDOG_SELFTEST: '1', NAVIDOG_DATA_DIR: join(directory, 'app') }
delete env.ELECTRON_RUN_AS_NODE
try {
  const result = spawnSync(
    electron,
    [
      '--no-sandbox',
      '--ozone-platform=headless',
      '--disable-gpu',
      '--user-data-dir=' + directory,
      '.'
    ],
    {
      env,
      encoding: 'utf8',
      timeout: 30000,
      killSignal: 'SIGKILL'
    }
  )
  if (result.stderr) process.stderr.write(result.stderr)
  const report = JSON.parse(result.stdout.trim().split('\n').at(-1))
  console.log(JSON.stringify(report))
  if (report.ok) {
    if (process.env.NAVIDOG_MYSQL_PORT) assert.ok(report.mysql?.sslCipher, 'Ssl_cipher missing')
    assert.ok(
      result.stdout.split('\n').includes('Database worker closed'),
      'worker close acknowledgement missing'
    )
  }
  process.exitCode = result.status === 0 && report.ok === true ? 0 : 1
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: String(error) }))
  process.exitCode = 1
} finally {
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
}
