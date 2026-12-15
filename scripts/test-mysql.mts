import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createConnection } from 'mysql2/promise'

const password = randomBytes(32).toString('hex')
const docker = (...args: string[]): string =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, MYSQL_ROOT_PASSWORD: password }
  }).trim()

// Only remove a container this invocation actually created.
const name = 'navidog-mysql-test'
const id = docker(
  'create',
  '--name',
  name,
  '-e',
  'MYSQL_ROOT_PASSWORD',
  '-p',
  '127.0.0.1::3306',
  'mysql:8.4',
  '--ssl-ca=/tmp/test-cert.pem',
  '--ssl-cert=/tmp/test-cert.pem',
  '--ssl-key=/tmp/test-key.pem'
)
const tls = mkdtempSync(join(process.cwd(), 'node_modules', 'navidog-tls-'))
const cleanup = (): void => {
  rmSync(tls, { recursive: true, force: true })
  docker('rm', '-f', '-v', id)
  console.log(`${name} removed`)
}
process.once('exit', cleanup)
process.once('SIGINT', () => process.exit(130))
process.once('SIGTERM', () => process.exit(143))
try {
  // Trust this disposable server certificate in the test process only. No DNS SAN.
  execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-x509',
      '-nodes',
      '-newkey',
      'rsa:2048',
      '-days',
      '1',
      '-subj',
      '/CN=test-server',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      'test-key.pem',
      '-out',
      'test-cert.pem'
    ],
    { cwd: tls, stdio: 'pipe' }
  )
  for (const file of ['test-key.pem', 'test-cert.pem']) {
    chmodSync(join(tls, file), 0o644)
    docker('cp', join(tls, file), id + ':/tmp/' + file)
  }
  docker('start', id)
  const port = Number(docker('port', id, '3306/tcp').split(':').at(-1))
  const deadline = Date.now() + 90000
  for (;;) {
    let connection
    try {
      connection = await createConnection({
        host: '127.0.0.1',
        user: 'root',
        port,
        password,
        allowPublicKeyRetrieval: true,
        connectTimeout: 1500
      })
      await connection.query('SELECT 1')
      break
    } catch (error) {
      if (Date.now() >= deadline) throw error
      await delay(500)
    } finally {
      connection?.destroy()
    }
  }
  console.log(`${name} ready on 127.0.0.1:${port} (SELECT 1)`)
  const env = {
    ...process.env,
    NODE_EXTRA_CA_CERTS: join(tls, 'test-cert.pem'),
    NAVIDOG_MYSQL_PORT: String(port),
    NAVIDOG_MYSQL_PASSWORD: password
  }
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--config',
      'vitest.mysql.config.mts',
      ...process.argv.slice(2)
    ],
    {
      stdio: 'inherit',
      env
    }
  )
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
  if (result.status === 0) {
    const ui = spawnSync(process.execPath, [process.env.npm_execpath!, 'run', 'selftest'], {
      stdio: 'inherit',
      env
    })
    if (ui.error) throw ui.error
    process.exitCode = ui.status ?? 1
  }
} finally {
  process.off('exit', cleanup)
  cleanup()
}
