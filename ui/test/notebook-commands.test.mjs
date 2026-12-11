import test from 'node:test'
import assert from 'node:assert/strict'
import { cellCommand, changeCells } from '../src/notebook-commands.ts'
import { notebookEnterAction } from '../src/notebook.ts'

const cell = { id: 'existing', source: ['1 + 1'], cell_type: 'code', metadata: { tags: ['tag'] },
  execution_count: 7, outputs: [{ output_type: 'stream', text: '2' }] }
const other = { ...cell, id: 'second', source: '3' }

test('run modifiers select a single-cell action and reject composing input', () => {
  const enter = { code: 'NumpadEnter', key: 'Unidentified' }
  assert.equal(notebookEnterAction({ ...enter, altKey: true }), 'insert')
  assert.equal(notebookEnterAction({ ...enter, shiftKey: true }), 'advance')
  assert.equal(notebookEnterAction({ ...enter, ctrlKey: true }), 'stay')
  assert.equal(notebookEnterAction({ ...enter, altKey: true, isComposing: true }), null)
})

test('commands use physical keys without stealing system shortcuts or IME input', () => {
  const event = { code: 'KeyC', key: 'с' }
  assert.equal(cellCommand(event), 'copy')
  for (const flag of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey', 'isComposing']) {
    assert.equal(cellCommand({ ...event, [flag]: true }), null)
  }
  assert.equal(cellCommand({ code: 'KeyD' }), 'firstD')
  assert.equal(cellCommand({ code: 'KeyD' }, true), 'delete')
  assert.equal(cellCommand({ code: 'KeyV', shiftKey: true }), 'pasteAbove')
  assert.equal(cellCommand({ code: 'ArrowDown', altKey: true }), 'down')
})

test('insertions and moves keep the selected cell and preserve neighbors', () => {
  const cells = [cell, other]
  const above = changeCells(cells, 1, 'above')
  const below = changeCells(cells, 0, 'below')
  for (const result of [above, below]) {
    assert.equal(result.index, 1)
    assert.equal(result.cells[1].source.length, 0)
    assert.deepEqual([result.cells[0], result.cells[2]], cells)
  }
  assert.deepEqual(changeCells(cells, 1, 'up'), { cells: [other, cell], index: 0 })
  assert.equal(changeCells(cells, 0, 'up'), undefined)
  assert.deepEqual(cells, [cell, other])
})

test('cut, paste and undo work for an empty notebook without duplicating cell ids', () => {
  const cut = changeCells([cell], 0, 'cut')
  assert.deepEqual(cut, { cells: [], index: 0 })
  const pasted = changeCells([], 0, 'paste', cell)
  assert.notEqual(pasted.cells[0].id, cell.id)
  assert.deepEqual(pasted.cells[0].outputs, cell.outputs)
  const restored = changeCells(pasted.cells, 0, 'restore', undefined, { cell, index: 0 })
  assert.deepEqual(restored.cells, [cell, pasted.cells[0]])
  assert.equal(changeCells([], 0, 'delete'), undefined)
})

test('cell type conversion keeps source and metadata and removes incompatible fields', () => {
  const md = changeCells([cell], 0, 'markdown').cells[0]
  assert.deepEqual(md, { id: cell.id, metadata: cell.metadata, source: cell.source, cell_type: 'markdown' })
  const code = changeCells([{ ...md, attachments: {} }], 0, 'code').cells[0]
  assert.deepEqual(code, { ...cell, outputs: [], execution_count: null })
  assert.equal(cell.execution_count, 7)
})
