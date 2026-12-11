import { newCell, type Cell } from './notebook.ts'

const commandKeys = {
  Enter: 'edit', NumpadEnter: 'edit', ArrowUp: 'prev', KeyK: 'prev', ArrowDown: 'next', KeyJ: 'next',
  KeyA: 'above', KeyB: 'below', KeyY: 'code', KeyM: 'markdown', KeyR: 'raw',
  KeyX: 'cut', KeyC: 'copy', KeyV: 'paste', KeyD: 'firstD', KeyZ: 'restore', KeyH: 'help',
} as const

// Only a focused cell wrapper is in command mode. Textareas own their normal editing keys.
export function cellCommand(event: KeyboardEvent, pendingDelete: boolean) {
  if (event.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey) return null
  const code = event.code || event.key
  if (event.altKey) {
    if (event.shiftKey) return null
    return code === 'ArrowUp' ? 'up' : code === 'ArrowDown' ? 'down' : null
  }
  if (event.shiftKey) return code === 'KeyV' ? 'pasteAbove' : null
  if (code === 'KeyD' && pendingDelete) return 'delete'
  return commandKeys[code as keyof typeof commandKeys] ?? null
}

export type CellAction = Exclude<ReturnType<typeof cellCommand>, null | 'firstD' | 'help' | 'edit'>
export type Removed = { cell: Cell; index: number }

export function changeCells(cells: Cell[], index: number, action: CellAction,
  clipboard?: Cell, removed?: Removed) {
  const cell = cells[index]
  const insert = (at: number, value: Cell) => ({
    cells: [...cells.slice(0, at), value, ...cells.slice(at)], index: at,
  })
  const below = cell ? index + 1 : 0
  switch (action) {
    case 'above': case 'below':
      return insert(action === 'above' ? index : below, newCell('code'))
    case 'paste': case 'pasteAbove':
      if (!clipboard) return
      return insert(action === 'pasteAbove' ? index : below, { ...clipboard, id: crypto.randomUUID().slice(0, 8) })
    case 'restore':
      if (!removed) return
      return insert(Math.min(removed.index, cells.length), removed.cell)
  }
  if (!cell) return
  switch (action) {
    case 'copy': return { cells, index }
    case 'cut': case 'delete':
      return { cells: cells.filter((_, i) => i !== index), index: Math.max(0, Math.min(index, cells.length - 2)) }
    case 'prev': case 'next':
      return { cells, index: Math.min(cells.length - 1, Math.max(0, index + (action === 'prev' ? -1 : 1))) }
    case 'up': case 'down': {
      const to = index + (action === 'up' ? -1 : 1)
      if (!cells[to]) return
      const moved = [...cells]
      moved[index] = moved[to]
      moved[to] = cell
      return { cells: moved, index: to }
    }
    case 'code': case 'markdown': case 'raw': {
      if (cell.cell_type === action) return
      const next = { ...cell, cell_type: action }
      if (action === 'code') {
        delete next.attachments
        next.outputs = []
        next.execution_count = null
      } else {
        delete next.outputs
        delete next.execution_count
      }
      return { cells: cells.map((c, i) => i === index ? next : c), index }
    }
  }
}
