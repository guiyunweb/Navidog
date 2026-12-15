import { useRef, useEffect, useState } from 'react'
import type { Connection } from '../../../shared/api'

export default function Connect({
  locked,
  cancel,
  save
}: {
  locked?: Connection
  cancel: () => void
  save: (c: Connection) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [mysql, setMysql] = useState(!!locked)
  const [secure, setSecure] = useState(false)
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [ssl, setSsl] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    dialog.current?.showModal()
    window.navidog
      .canSavePassword()
      .then(setSecure)
      .catch(() => setSecure(false))
  }, [])

  async function choose(create: boolean): Promise<void> {
    try {
      const file = await window.navidog.chooseFile(create)
      if (file) {
        setPath(file)
        if (!name) setName(file.split(/[\\/]/).pop() ?? '')
      }
    } catch (e) {
      setError(String(e))
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const read = (key: string): string => String(form.get(key) ?? '')
    setBusy(true)
    try {
      if (locked) save(await window.navidog.unlock(locked.id, read('password')))
      else if (mysql)
        save(
          await window.navidog.addMysql(
            name,
            {
              host: read('host'),
              port: Number(read('port')),
              user: read('user'),
              database: read('database'),
              ssl,
              verifyCertificate: form.has('verify')
            },
            read('password')
          )
        )
      else save(await window.navidog.addConnection(name, path))
    } catch (e) {
      setError(String(e))
      setBusy(false)
    }
  }

  return (
    <dialog
      className="sheet"
      ref={dialog}
      onCancel={(e) => (busy ? e.preventDefault() : cancel())}
      aria-label={locked ? '连接 MySQL' : '新建连接'}
    >
      <form onSubmit={submit} autoComplete="off">
        <h3>
          <span className="badge">{mysql ? 'My' : 'Lt'}</span>
          {locked ? '连接 · ' + locked.name : '新建连接'}
        </h3>
        <fieldset className="form" disabled={busy}>
          {!locked && (
            <>
              <label htmlFor="engine">数据库类型</label>
              <select
                id="engine"
                value={mysql ? 'MySQL' : 'SQLite'}
                onChange={(e) => {
                  setMysql(e.target.value === 'MySQL')
                  setError('')
                }}
              >
                <option>SQLite</option>
                <option>MySQL</option>
              </select>
              <label htmlFor="name">连接名</label>
              <input
                id="name"
                required
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={mysql ? 'MySQL 连接名' : '本地 SQLite'}
              />
            </>
          )}
          {!mysql ? (
            <>
              <label htmlFor="path">数据库文件</label>
              <div className="row2">
                <input
                  id="path"
                  required
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder="输入绝对路径"
                />
                <button type="button" className="btn" onClick={() => choose(false)}>
                  浏览…
                </button>
                <button type="button" className="btn" onClick={() => choose(true)}>
                  新建…
                </button>
              </div>
            </>
          ) : (
            <>
              {!locked && (
                <>
                  <label htmlFor="host">主机</label>
                  <div className="row2">
                    <input id="host" name="host" required defaultValue="127.0.0.1" />
                    <label htmlFor="port">端口</label>
                    <input
                      id="port"
                      name="port"
                      type="number"
                      required
                      defaultValue="3306"
                      min="1"
                      max="65535"
                    />
                  </div>
                  <label htmlFor="user">用户</label>
                  <input id="user" name="user" required />
                </>
              )}
              <label htmlFor="password">密码</label>
              <input
                type="password"
                id="password"
                name="password"
                autoFocus={!!locked}
                autoComplete="new-password"
              />
              {!locked && (
                <>
                  <label htmlFor="database">默认库</label>
                  <input id="database" name="database" placeholder="可选" />
                  <label htmlFor="ssl">SSL</label>
                  <div className="row2">
                    <input
                      id="ssl"
                      type="checkbox"
                      checked={ssl}
                      onChange={(e) => setSsl(e.target.checked)}
                    />
                    <label className="row2">
                      <input type="checkbox" name="verify" defaultChecked disabled={!ssl} />
                      校验证书
                    </label>
                  </div>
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
        <div className="sheet-foot">
          <span className="tb-spacer">
            {mysql ? (secure ? '密码由系统加密保存' : '密码仅本次有效') : '文件不存在时会自动创建'}
          </span>
          <button className="btn" type="button" disabled={busy} onClick={cancel}>
            取消
          </button>
          <button
            className="btn blue"
            disabled={busy || (!locked && (!name.trim() || (!mysql && !path)))}
          >
            {busy ? '连接中…' : locked ? '连接' : '保存'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
