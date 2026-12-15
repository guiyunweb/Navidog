import { useRef, useEffect, useState } from 'react'
import type { Connection } from '../../../shared/api'

export default function Connect({
  cancel,
  save
}: {
  cancel: () => void
  save: (c: Connection) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    dialog.current?.showModal()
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
  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    setBusy(true)
    try {
      save(await window.navidog.addConnection(name, path))
    } catch (e) {
      setError(String(e))
      setBusy(false)
    }
  }

  return (
    <dialog className="sheet" ref={dialog} onCancel={cancel} aria-label="新建连接">
      <form onSubmit={submit}>
        <h3>
          <span className="badge">Lt</span>新建连接 · SQLite
        </h3>
        <div className="form">
          <label htmlFor="name">连接名</label>
          <input
            id="name"
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="本地 SQLite"
          />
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
        </div>
        {error && (
          <p role="alert" className="st-err">
            {error}
          </p>
        )}
        <div className="sheet-foot">
          <span className="tb-spacer">文件不存在时会自动创建</span>
          <button className="btn" type="button" onClick={cancel}>
            取消
          </button>
          <button className="btn blue" disabled={busy || !name.trim() || !path}>
            保存
          </button>
        </div>
      </form>
    </dialog>
  )
}
