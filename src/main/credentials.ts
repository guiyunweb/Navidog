import type { safeStorage } from 'electron'

// Only the utility process can call this channel. Never accept ciphertext from the renderer.
export type CredentialRequest =
  { op: 'encrypt'; password: string } | { op: 'decrypt'; ciphertext: Uint8Array }
export type Credentials = (request: CredentialRequest) => Promise<string | Uint8Array>

export function canSavePassword(storage: typeof safeStorage): boolean {
  return (
    storage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || storage.getSelectedStorageBackend() !== 'basic_text')
  )
}

export function credentials(storage?: typeof safeStorage): Credentials {
  return async (request) => {
    if (!storage || !canSavePassword(storage)) {
      if (request.op === 'encrypt') return new Uint8Array()
      throw new Error('系统密码存储不可用')
    }
    return request.op === 'encrypt'
      ? storage.encryptString(request.password)
      : storage.decryptString(Buffer.from(request.ciphertext))
  }
}
