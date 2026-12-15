import type { Credentials } from './credentials'
import { SqliteDriver } from './db/sqlite'
import { Store } from './db/store'
import type { Reply, Request } from '../shared/api'
import { DatabaseService } from './db/service'
import { fixturePath } from './db/app-data'

const directory = process.argv[2]
async function initialize(): Promise<void> {
  if (process.env.NAVIDOG_SELFTEST === '1') {
    const store = new Store(directory)
    const fixture = new SqliteDriver({ name: '自检', path: fixturePath(directory) }, (entry) =>
      store.record(entry)
    )
    await fixture.connect()
    await fixture.query('CREATE TABLE sample (id INTEGER PRIMARY KEY);')
    await fixture.close()
    store.close()
  }
}
const ready = initialize()
type CredentialReply = { credentialId: number; value: string | Uint8Array; error?: string }
const pending = new Map<number, (reply: CredentialReply) => void>()
let seq = 0
const vault: Credentials = (credential) =>
  new Promise((resolve, reject) => {
    pending.set(++seq, (reply) =>
      reply.error ? reject(new Error(reply.error)) : resolve(reply.value)
    )
    process.parentPort.postMessage({ seq, credential })
  })
const service = new DatabaseService(directory, vault)
type Message = { seq: number; request: Request } | CredentialReply | { close: true }
process.parentPort.on('message', async ({ data }: { data: Message }) => {
  if ('close' in data) {
    // Close MySQL sessions and pools and checkpoint SQLite before the process goes away.
    try {
      await service.close()
      console.log('Database worker closed')
      process.exit(0)
    } catch (cause) {
      console.error('关闭数据库连接时出错', cause)
      process.exit(1)
    }
  }
  if ('credentialId' in data) {
    pending.get(data.credentialId)?.(data)
    pending.delete(data.credentialId)
    return
  }
  let reply: Reply
  try {
    await ready
    reply = { value: await service.handle(data.request) }
  } catch (cause) {
    reply = { error: cause instanceof Error ? cause.message : String(cause) }
  }
  process.parentPort.postMessage({ seq: data.seq, reply })
})
