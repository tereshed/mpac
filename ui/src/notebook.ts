type Lines = string | string[]
type ObjectMap = Record<string, unknown>
export interface Cell {
  id?: string
  cell_type: 'code' | 'markdown' | 'raw'
  metadata: ObjectMap
  attachments?: ObjectMap
  source: Lines
  outputs?: ObjectMap[]
  execution_count?: number | null
}
export interface Notebook {
  nbformat: 4
  nbformat_minor: number
  metadata: ObjectMap
  cells: Cell[]
}
export interface NotebookDraft { content: string; revision: string; text: string }
export interface Result {
  outputs: ObjectMap[]
  execution_count: number | null
  python: string
  failed: boolean
  error?: string
}

const isObject = (value: unknown): value is ObjectMap => !!value && typeof value === 'object' && !Array.isArray(value)
const isLines = (value: unknown): value is Lines => typeof value === 'string' ||
  (Array.isArray(value) && value.every(part => typeof part === 'string'))
export const lines = (value: unknown) => isLines(value) ? typeof value === 'string' ? value : value.join('') : ''

export function parseNotebook(text: string): Notebook | null {
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/, ''))
    if (data?.nbformat !== 4 || !isObject(data.metadata) || !Array.isArray(data.cells) ||
      !data.cells.every((cell: unknown) => isObject(cell) && isLines(cell.source) &&
        ['code', 'markdown', 'raw'].includes(String(cell.cell_type)) && typeof cell.cell_type === 'string' &&
        (cell.id === undefined || typeof cell.id === 'string') &&
        (cell.execution_count == null || Number.isInteger(cell.execution_count)) &&
        (cell.outputs === undefined || (Array.isArray(cell.outputs) && cell.outputs.every(isObject))))) return null
    return data
  } catch { return null }
}

export function pythonNotebook(book: Notebook): boolean {
  const { kernelspec, language_info } = book.metadata
  const language = (isObject(language_info) && language_info.name) || (isObject(kernelspec) && kernelspec.language)
  if (language) return typeof language === 'string' && /^python[\d. ]*$/i.test(language)
  return !isObject(kernelspec) || !kernelspec.name || /python/i.test(String(kernelspec.name))
}

type CellKey = Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'keyCode'>

export function notebookEnterAction(event: CellKey) {
  if (event.isComposing || event.keyCode === 229) return null
  if (event.key !== 'Enter' && event.code !== 'Enter' && event.code !== 'NumpadEnter') return null
  if (event.altKey) return event.shiftKey || event.ctrlKey || event.metaKey ? null : 'insert'
  if (event.shiftKey) return 'advance'
  return event.ctrlKey || event.metaKey ? 'stay' : null
}

export function executionIndices(cells: Cell[], target: number | 'all'): number[] {
  if (target !== 'all') return cells[target]?.cell_type === 'code' ? [target] : []
  return cells.flatMap((cell, index) => cell.cell_type === 'code' ? [index] : [])
}

export function withSource(cell: Cell, text: string): Cell {
  const source = Array.isArray(cell.source) ? text.match(/[^\n]*\n|[^\n]+$/g) || [] : text
  return { ...cell, source }
}

export function newCell(cell_type: 'code' | 'markdown'): Cell {
  const cell = { id: crypto.randomUUID().slice(0, 8), cell_type, source: [], metadata: {} }
  return cell_type === 'code' ? { ...cell, execution_count: null, outputs: [] } : cell
}

export function renderOutput(out: ObjectMap) {
  const strip = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
  if (out.output_type === 'stream') return { text: strip(lines(out.text)), error: out.name === 'stderr' }
  if (out.output_type === 'error') {
    const trace = Array.isArray(out.traceback) ? out.traceback.filter(x => typeof x === 'string').join('\n') : ''
    return { text: strip(trace || lines(out.ename) + ': ' + lines(out.evalue)), error: true }
  }
  if (isObject(out.data)) {
    for (const mime of ['image/png', 'image/jpeg']) {
      const data = lines(out.data[mime]).replace(/\s/g, '')
      if (data && /^[A-Za-z0-9+/]+=*$/.test(data)) return { image: 'data:' + mime + ';base64,' + data }
    }
    if (isLines(out.data['text/plain'])) return { text: strip(lines(out.data['text/plain'])) }
  }
  return {}
}
