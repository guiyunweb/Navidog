import { readFile } from 'node:fs/promises'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { Client } from 'ssh2'
import type { SshOptions } from '../../shared/api'

export interface SshTunnel {
  host: string
  port: number
  close(): Promise<void>
}

export async function openSshTunnel(
  ssh: SshOptions,
  secret: string,
  targetHost: string,
  targetPort: number,
  timeoutMs = 15000
): Promise<SshTunnel> {
  if (
    !ssh.host.trim() ||
    !ssh.user.trim() ||
    !Number.isInteger(ssh.port) ||
    ssh.port < 1 ||
    ssh.port > 65535
  ) {
    throw new Error('请填写有效的 SSH 主机、端口和用户名')
  }
  let privateKey: Buffer | undefined
  if (ssh.authType === 'key') {
    if (!ssh.privateKeyPath?.trim()) throw new Error('请选择 SSH 私钥文件')
    privateKey = await readFile(ssh.privateKeyPath.trim())
  }

  const client = new Client()
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(new Error('SSH 连接失败：' + err.message))
    client.once('error', onError)
    client.once('ready', () => {
      client.off('error', onError)
      resolve()
    })
    client.connect({
      host: ssh.host.trim(),
      port: ssh.port,
      username: ssh.user.trim(),
      readyTimeout: timeoutMs,
      ...(ssh.authType === 'key'
        ? { privateKey, ...(secret ? { passphrase: secret } : {}) }
        : { password: secret })
    })
  })

  const server: Server = createServer((socket) => {
    client.forwardOut(
      socket.remoteAddress || '127.0.0.1',
      socket.remotePort || 0,
      targetHost,
      targetPort,
      (err, stream) => {
        if (err) {
          socket.destroy(err)
          return
        }
        socket.pipe(stream).pipe(socket)
        socket.on('error', () => stream.end())
        stream.on('error', () => socket.end())
      }
    )
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (err) {
    client.end()
    throw err
  }

  const address = server.address() as AddressInfo
  return {
    host: '127.0.0.1',
    port: address.port,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      client.end()
    }
  }
}
