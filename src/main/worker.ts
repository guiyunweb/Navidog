import type { Credentials } from './credentials'
import type { Reply, Request } from '../shared/api'
import { DatabaseService } from './db/service'

const directory = process.argv[2]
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

const service = new DatabaseService(directory, vault, process.env.NAVIDOG_SELFTEST !== '1')

type Message = { seq: number; request: Request } | CredentialReply | { close: true }
process.parentPort.on('message', async ({ data }: { data: Message }) => {
  if ('close' in data) {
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
    reply = { value: await service.handle(data.request) }
  } catch (cause) {
    reply = { error: cause instanceof Error ? cause.message : String(cause) }
  }
  process.parentPort.postMessage({ seq: data.seq, reply })
})
