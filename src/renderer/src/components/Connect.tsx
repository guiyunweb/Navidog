import { useEffect, useRef, useState } from 'react'
import type { Connection, ConnectionColor, MysqlOptions } from '../../../shared/api'
import { COLOR_HEX } from '../utils'

type SheetTab = 'general' | 'advanced' | 'ssl' | 'ssh'
const COLORS: { key: ConnectionColor; title: string }[] = [
  { key: '', title: '无' },
  { key: 'red', title: '红色（生产提醒）' },
  { key: 'orange', title: '橙色' },
  { key: 'green', title: '绿色' },
  { key: 'blue', title: '蓝色' },
  { key: 'purple', title: '紫色' }
]

export default function Connect({
  locked,
  editing,
  groups,
  cancel,
  save
}: {
  locked?: Connection
  editing?: Connection
  groups: string[]
  cancel: () => void
  save: (c: Connection) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const init = editing?.mysql
  const [tab, setTab] = useState<SheetTab>('general')
  const [secure, setSecure] = useState(false)
  const [name, setName] = useState(editing?.name ?? '')
  const [host, setHost] = useState(init?.host ?? '127.0.0.1')
  const [port, setPort] = useState(String(init?.port ?? 3306))
  const [user, setUser] = useState(init?.user ?? 'root')
  const [password, setPassword] = useState('')
  const [database, setDatabase] = useState(init?.database ?? '')
  const [group, setGroup] = useState(init?.group ?? '')
  const [color, setColor] = useState<ConnectionColor>(init?.color ?? '')
  const [connectTimeout, setConnectTimeout] = useState(String(init?.connectTimeout ?? 10))
  const [ssl, setSsl] = useState(init ? init.ssl : true)
  const [verify, setVerify] = useState(init ? init.verifyCertificate : true)
  const [caPath, setCaPath] = useState(init?.caPath ?? '')

  const [sshEnabled, setSshEnabled] = useState(Boolean(init?.ssh?.enabled))
  const [sshHost, setSshHost] = useState(init?.ssh?.host ?? '')
  const [sshPort, setSshPort] = useState(String(init?.ssh?.port ?? 22))
  const [sshUser, setSshUser] = useState(init?.ssh?.user ?? '')
  const [sshAuthType, setSshAuthType] = useState<'password' | 'key'>(
    init?.ssh?.authType ?? 'password'
  )
  const [sshPrivateKeyPath, setSshPrivateKeyPath] = useState(init?.ssh?.privateKeyPath ?? '')
  const [sshSecret, setSshSecret] = useState('')

  const [error, setError] = useState('')
  const [testOk, setTestOk] = useState('')
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)

  useEffect(() => {
    dialog.current?.showModal()
    window.navidog
      .canSavePassword()
      .then(setSecure)
      .catch(() => setSecure(false))
  }, [])

  function buildOptions(): MysqlOptions {
    return {
      host: host.trim(),
      port: Number(port),
      user: user.trim(),
      database: database.trim(),
      ssl,
      verifyCertificate: verify,
      caPath: caPath.trim() || undefined,
      connectTimeout: Number(connectTimeout) || 10,
      group: group.trim() || undefined,
      color: color || undefined,
      ssh: sshEnabled
        ? {
            enabled: true,
            host: sshHost.trim(),
            port: Number(sshPort) || 22,
            user: sshUser.trim(),
            authType: sshAuthType,
            privateKeyPath: sshAuthType === 'key' ? sshPrivateKeyPath.trim() : undefined
          }
        : undefined
    }
  }

  async function pickFile(setter: (p: string) => void, title: string): Promise<void> {
    const file = await window.navidog.chooseFile({ title })
    if (file) setter(file)
  }

  async function testConnection(): Promise<void> {
    if (testing || busy) return
    setTesting(true)
    setError('')
    setTestOk('')
    try {
      const res = await window.navidog.testMysql(buildOptions(), password, sshSecret)
      setTestOk(`✓ 连接成功 · MySQL ${res.version} · ${res.ms} ms`)
    } catch (e) {
      setError(String(e))
    } finally {
      setTesting(false)
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (locked) {
        save(await window.navidog.unlock(locked.id, password, sshSecret))
      } else if (editing) {
        save(
          await window.navidog.updateMysql(
            editing.id,
            name,
            buildOptions(),
            password !== '' ? password : undefined,
            sshSecret !== '' ? sshSecret : undefined
          )
        )
      } else {
        save(await window.navidog.addMysql(name, buildOptions(), password, sshSecret))
      }
    } catch (e) {
      setError(String(e))
      setBusy(false)
    }
  }

  const title = locked
    ? '连接 · ' + locked.name
    : editing
      ? '编辑连接 · ' + editing.name
      : '新建 MySQL 连接'

  return (
    <dialog
      className="sheet"
      ref={dialog}
      onCancel={(e) => (busy ? e.preventDefault() : cancel())}
      aria-label={title}
    >
      <form onSubmit={submit} autoComplete="off">
        <h3>
          <span className="badge my">My</span>
          {title}
        </h3>

        {!locked && (
          <div className="sheet-tabs">
            <div className="seg">
              {(
                [
                  ['general', '常规'],
                  ['advanced', '高级'],
                  ['ssl', 'SSL'],
                  ['ssh', 'SSH 隧道']
                ] as const
              ).map(([k, label]) => (
                <button
                  type="button"
                  key={k}
                  className={tab === k ? 'on' : ''}
                  onClick={() => setTab(k)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        <fieldset className="form" disabled={busy}>
          {locked ? (
            <>
              <label htmlFor="password">MySQL 密码</label>
              <input
                type="password"
                id="password"
                name="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                autoComplete="new-password"
              />
              {locked.mysql.ssh?.enabled && (
                <>
                  <label htmlFor="sshSecret">
                    {locked.mysql.ssh.authType === 'key' ? 'SSH 私钥口令' : 'SSH 密码'}
                  </label>
                  <input
                    type="password"
                    id="sshSecret"
                    value={sshSecret}
                    onChange={(e) => setSshSecret(e.target.value)}
                    placeholder="可选"
                    autoComplete="new-password"
                  />
                </>
              )}
            </>
          ) : (
            <>
              {tab === 'general' && (
                <>
                  <label htmlFor="name">连接名</label>
                  <input
                    id="name"
                    required
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：本地 MySQL 8 / 生产只读库"
                  />
                  <label htmlFor="host">主机</label>
                  <div className="row2">
                    <input
                      id="host"
                      name="host"
                      required
                      value={host}
                      onChange={(e) => setHost(e.target.value)}
                    />
                    <label htmlFor="port">端口</label>
                    <input
                      id="port"
                      name="port"
                      type="number"
                      required
                      value={port}
                      onChange={(e) => setPort(e.target.value)}
                      min="1"
                      max="65535"
                      style={{ width: 84, flex: 'none' }}
                    />
                  </div>
                  <label htmlFor="user">用户</label>
                  <input
                    id="user"
                    name="user"
                    required
                    value={user}
                    onChange={(e) => setUser(e.target.value)}
                  />
                  <label htmlFor="password">密码</label>
                  <input
                    type="password"
                    id="password"
                    name="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={editing ? '留空保持原密码不变' : ''}
                    autoComplete="new-password"
                  />
                  <label htmlFor="database">默认库</label>
                  <input
                    id="database"
                    name="database"
                    value={database}
                    onChange={(e) => setDatabase(e.target.value)}
                    placeholder="可选"
                  />
                  <label htmlFor="group">分组</label>
                  <input
                    id="group"
                    list="conn-groups"
                    value={group}
                    onChange={(e) => setGroup(e.target.value)}
                    placeholder="可选，例如：开发环境 / 生产环境"
                  />
                  <datalist id="conn-groups">
                    {groups.map((g) => (
                      <option key={g} value={g} />
                    ))}
                  </datalist>
                  <label>颜色标记</label>
                  <div className="color-picker">
                    {COLORS.map((c) => (
                      <button
                        type="button"
                        key={c.key || 'none'}
                        title={c.title}
                        className={'color-dot' + (color === c.key ? ' on' : '')}
                        style={{
                          background: c.key ? COLOR_HEX[c.key] : 'var(--line-strong)'
                        }}
                        onClick={() => setColor(c.key)}
                      />
                    ))}
                    <span style={{ color: 'var(--text3)', fontSize: 11 }}>
                      {color === 'red' ? '生产连接醒目提醒' : '区分环境'}
                    </span>
                  </div>
                </>
              )}

              {tab === 'advanced' && (
                <>
                  <label htmlFor="timeout">连接超时(秒)</label>
                  <input
                    id="timeout"
                    type="number"
                    min="1"
                    max="120"
                    value={connectTimeout}
                    onChange={(e) => setConnectTimeout(e.target.value)}
                  />
                  <label>密码存储</label>
                  <span style={{ color: 'var(--text2)', fontSize: 12 }}>
                    {secure
                      ? '密码及 SSH 凭据使用系统钥匙串加密保存'
                      : '当前环境无系统钥匙串，密码仅本次会话有效'}
                  </span>
                </>
              )}

              {tab === 'ssl' && (
                <>
                  <label htmlFor="ssl">启用 SSL</label>
                  <div className="row2">
                    <input
                      id="ssl"
                      type="checkbox"
                      checked={ssl}
                      onChange={(e) => setSsl(e.target.checked)}
                    />
                    <label className="row2" style={{ textAlign: 'left' }}>
                      <input
                        type="checkbox"
                        name="verify"
                        checked={verify}
                        onChange={(e) => setVerify(e.target.checked)}
                        disabled={!ssl}
                      />
                      校验证书与主机名
                    </label>
                  </div>
                  <label htmlFor="caPath">CA 证书文件</label>
                  <div className="row2">
                    <input
                      id="caPath"
                      value={caPath}
                      disabled={!ssl}
                      onChange={(e) => setCaPath(e.target.value)}
                      placeholder="可选，自定义 PEM CA 路径"
                    />
                    <button
                      type="button"
                      className="btn"
                      disabled={!ssl}
                      onClick={() => pickFile(setCaPath, '选择 CA 证书')}
                    >
                      选择…
                    </button>
                  </div>
                </>
              )}

              {tab === 'ssh' && (
                <>
                  <label htmlFor="sshEnabled">使用 SSH 隧道</label>
                  <div className="row2">
                    <input
                      id="sshEnabled"
                      type="checkbox"
                      checked={sshEnabled}
                      onChange={(e) => setSshEnabled(e.target.checked)}
                    />
                    <span style={{ color: 'var(--text2)' }}>通过跳板机加密转发 MySQL 端口</span>
                  </div>
                  <label htmlFor="sshHost">SSH 主机</label>
                  <div className="row2">
                    <input
                      id="sshHost"
                      disabled={!sshEnabled}
                      value={sshHost}
                      onChange={(e) => setSshHost(e.target.value)}
                      placeholder="跳板机 IP 或域名"
                    />
                    <label htmlFor="sshPort">端口</label>
                    <input
                      id="sshPort"
                      type="number"
                      disabled={!sshEnabled}
                      value={sshPort}
                      onChange={(e) => setSshPort(e.target.value)}
                      style={{ width: 76, flex: 'none' }}
                    />
                  </div>
                  <label htmlFor="sshUser">SSH 用户</label>
                  <input
                    id="sshUser"
                    disabled={!sshEnabled}
                    value={sshUser}
                    onChange={(e) => setSshUser(e.target.value)}
                  />
                  <label htmlFor="sshAuth">认证方式</label>
                  <select
                    id="sshAuth"
                    disabled={!sshEnabled}
                    value={sshAuthType}
                    onChange={(e) => setSshAuthType(e.target.value as 'password' | 'key')}
                  >
                    <option value="password">密码</option>
                    <option value="key">私钥文件</option>
                  </select>
                  {sshAuthType === 'key' && (
                    <>
                      <label htmlFor="sshKey">私钥文件</label>
                      <div className="row2">
                        <input
                          id="sshKey"
                          disabled={!sshEnabled}
                          value={sshPrivateKeyPath}
                          onChange={(e) => setSshPrivateKeyPath(e.target.value)}
                          placeholder="例如 ~/.ssh/id_ed25519"
                        />
                        <button
                          type="button"
                          className="btn"
                          disabled={!sshEnabled}
                          onClick={() => pickFile(setSshPrivateKeyPath, '选择 SSH 私钥')}
                        >
                          选择…
                        </button>
                      </div>
                    </>
                  )}
                  <label htmlFor="sshSecret">
                    {sshAuthType === 'key' ? '私钥口令' : 'SSH 密码'}
                  </label>
                  <input
                    id="sshSecret"
                    type="password"
                    disabled={!sshEnabled}
                    value={sshSecret}
                    onChange={(e) => setSshSecret(e.target.value)}
                    placeholder={
                      editing
                        ? '留空保持不变'
                        : sshAuthType === 'key'
                          ? '私钥无口令可留空'
                          : '输入 SSH 密码'
                    }
                    autoComplete="new-password"
                  />
                </>
              )}
            </>
          )}
        </fieldset>

        {error && (
          <p role="alert" className="st-err">
            {error}
          </p>
        )}
        {testOk && <p className="st-ok">{testOk}</p>}

        <div className="sheet-foot">
          {!locked && (
            <button
              className="btn"
              type="button"
              disabled={busy || testing || !host.trim() || !user.trim()}
              onClick={testConnection}
            >
              {testing ? '测试中…' : '测试连接'}
            </button>
          )}
          <span className="tb-spacer" style={{ color: 'var(--text3)', fontSize: 11.5 }}>
            {secure ? '密码由系统加密保存' : '密码仅本次有效'}
          </span>
          <button className="btn" type="button" disabled={busy} onClick={cancel}>
            取消
          </button>
          <button className="btn blue" disabled={busy || (!locked && !name.trim())}>
            {busy ? '连接中…' : locked ? '连接' : '保存'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
