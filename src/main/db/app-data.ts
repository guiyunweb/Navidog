import { readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

// The self-test fixture must live outside the protected data directory.
export function fixturePath(directory: string): string {
  return join(dirname(directory), 'fixture.db')
}

export const APP_DATA_ERROR = '不能以 SQLite 连接打开 Navidog 的应用数据'

// Resolve symlinks in the longest existing prefix of a path that may not exist yet.
function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(real(parent), basename(path))
  }
}

function inside(directory: string, path: string): boolean {
  const rest = relative(directory, path)
  return rest === '' || (rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest))
}

// True when path, through any symlink or hard link, names something in the data directory
// (navidog.db holds the connection list and encrypted passwords).
export function appDataGuard(directory: string): (path: string) => boolean {
  return (path) => {
    if (!path || path === ':memory:') return false
    const root = real(directory)
    if (inside(root, real(path))) return true
    let target
    try {
      target = statSync(path)
    } catch {
      return false
    }
    return readdirSync(root).some((name) => {
      try {
        const file = statSync(join(root, name))
        return file.isFile() && file.ino === target.ino && file.dev === target.dev
      } catch {
        return false
      }
    })
  }
}
