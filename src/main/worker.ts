import { join } from 'node:path'
import { SqliteDriver } from './db/sqlite'
import { Store } from './db/store'
import type { Reply, Request } from '../shared/api'
import { DatabaseService } from './db/service'

const directory = process.argv[2]
if (process.env.NAVIDOG_SELFTEST === '1') {
  const store = new Store(directory)
  const fixture = new SqliteDriver({ name: '自检', path: join(directory, 'fixture.db') }, (entry) =>
    store.record(entry)
  )
  fixture.connect()
  fixture.query('CREATE TABLE sample (id INTEGER PRIMARY KEY);')
  fixture.close()
  store.close()
}
const service = new DatabaseService(directory)
process.on('exit', () => service.close())
process.parentPort.on('message', ({ data }: { data: { seq: number; request: Request } }) => {
  let reply: Reply
  try {
    reply = { value: service.handle(data.request) }
  } catch (cause) {
    reply = { error: cause instanceof Error ? cause.message : String(cause) }
  }
  process.parentPort.postMessage({ seq: data.seq, reply })
})
