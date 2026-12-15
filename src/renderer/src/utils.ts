import type { ConnectionColor } from '../../shared/api'

export const COLOR_HEX: Record<ConnectionColor, string> = {
  '': '',
  red: '#FF3B30',
  orange: '#FF9500',
  green: '#34C759',
  blue: '#007AFF',
  purple: '#AF52DE'
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
