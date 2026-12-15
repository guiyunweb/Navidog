import { readFile } from 'node:fs/promises'
import type { Cell, ImportPreview } from '../../shared/api'

function csvEscape(value: Cell): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  if (/[",\r\n]/.test(str)) return '"' + str.replaceAll('"', '""') + '"'
  return str
}

export function buildCsv(
  headers: string[],
  rows: Cell[][],
  opts: { includeHeaders?: boolean; bom?: boolean } = {}
): Buffer {
  const lines: string[] = []
  if (opts.includeHeaders !== false && headers.length) {
    lines.push(headers.map((h) => csvEscape(h)).join(','))
  }
  for (const row of rows) {
    lines.push(row.map((v) => csvEscape(v)).join(','))
  }
  const body = lines.join('\r\n') + (lines.length ? '\r\n' : '')
  return Buffer.from((opts.bom ? '\uFEFF' : '') + body, 'utf8')
}

export function buildJson(headers: string[], rows: Cell[][]): Buffer {
  const records = rows.map((row) => {
    const obj: Record<string, Cell> = {}
    headers.forEach((h, i) => {
      obj[h || `col_${i + 1}`] = row[i] ?? null
    })
    return obj
  })
  return Buffer.from(JSON.stringify(records, null, 2), 'utf8')
}

export function parseCsv(text: string, delimiter = ','): string[][] {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text
  const sep = delimiter || ','
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === sep) {
      row.push(field)
      field = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

export async function previewImportFile(
  filePath: string,
  format: 'csv' | 'json' | 'sql',
  delimiter = ','
): Promise<ImportPreview> {
  const content = await readFile(filePath, 'utf8')
  if (format === 'sql') {
    const lines = content.split(/\r?\n/).filter((l) => l.trim())
    return {
      format,
      headers: ['SQL 脚本预览'],
      sampleRows: lines.slice(0, 15).map((l) => [l]),
      totalRows: lines.length
    }
  }
  if (format === 'json') {
    const parsed = JSON.parse(content)
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    const keySet = new Set<string>()
    for (const item of arr.slice(0, 50)) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        for (const k of Object.keys(item)) keySet.add(k)
      }
    }
    const headers = [...keySet]
    const sampleRows = arr.slice(0, 10).map((item) =>
      headers.map((h) => {
        const val = (item as Record<string, unknown>)[h]
        if (val === null || val === undefined) return ''
        return typeof val === 'object' ? JSON.stringify(val) : String(val)
      })
    )
    return { format, headers, sampleRows, totalRows: arr.length }
  }
  const rows = parseCsv(content, delimiter)
  const headers = rows[0] ?? []
  return {
    format: 'csv',
    headers,
    sampleRows: rows.slice(1, 11),
    totalRows: Math.max(0, rows.length - 1)
  }
}

export async function loadImportRows(
  filePath: string,
  format: 'csv' | 'json',
  opts: { skipHeader?: boolean; delimiter?: string; columnMap?: Record<string, string> }
): Promise<{ columns: string[]; rows: Cell[][] }> {
  const content = await readFile(filePath, 'utf8')
  if (format === 'json') {
    const parsed = JSON.parse(content)
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    const keySet = new Set<string>()
    for (const item of arr) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        for (const k of Object.keys(item)) keySet.add(k)
      }
    }
    const sourceKeys = [...keySet]
    const activeKeys = sourceKeys.filter((k) => !opts.columnMap || opts.columnMap[k] !== '')
    const targetCols = activeKeys.map((k) => opts.columnMap?.[k] || k)
    const rows: Cell[][] = arr.map((item) =>
      activeKeys.map((k) => {
        const v = (item as Record<string, unknown>)[k]
        if (v === null || v === undefined) return null
        if (typeof v === 'number' || typeof v === 'string') return v
        if (typeof v === 'boolean') return v ? 1 : 0
        return JSON.stringify(v)
      })
    )
    return { columns: targetCols, rows }
  }

  const parsed = parseCsv(content, opts.delimiter)
  if (!parsed.length) return { columns: [], rows: [] }
  const headers = parsed[0]
  const dataRows = opts.skipHeader === false ? parsed : parsed.slice(1)
  const indices: number[] = []
  const targetCols: string[] = []
  headers.forEach((h, idx) => {
    const mapped = opts.columnMap ? opts.columnMap[h] : h
    if (mapped) {
      indices.push(idx)
      targetCols.push(mapped)
    }
  })
  const rows: Cell[][] = dataRows.map((r) =>
    indices.map((idx) => {
      const val = r[idx]
      return val === undefined || val === '' ? null : val
    })
  )
  return { columns: targetCols, rows }
}
