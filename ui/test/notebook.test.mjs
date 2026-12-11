import test from 'node:test'
import assert from 'node:assert/strict'
import { lines, newCell, parseNotebook, pythonNotebook, renderOutput, withSource } from '../src/notebook.ts'

const cell = { cell_type: 'code', id: 'existing', metadata: { tags: ['keep'] }, source: ['a = 3\n', 'a + 4'], outputs: [], execution_count: null }
const notebook = { nbformat: 4, nbformat_minor: 5, cells: [cell], metadata: { kernelspec: { language: 'python' }, custom: { flag: true } } }

test('round trip preserves cell metadata, source representation and notebook extensions', () => {
  const book = parseNotebook(JSON.stringify(notebook))
  assert.deepEqual(book, notebook)
  assert.equal(pythonNotebook(book), true)
  assert.equal(lines(book.cells[0].source), 'a = 3\na + 4')
  assert.deepEqual(withSource(cell, 'a\n\n'), { ...cell, source: ['a\n', '\n'] })
  assert.equal(withSource({ ...cell, source: '' }, '1+1').source, '1+1')
  assert.equal(newCell('code').execution_count, null)
  assert.equal(newCell('markdown').outputs, undefined)
})

test('malformed notebooks cannot crash the view and other languages cannot run', () => {
  for (const data of [null, {}, { ...notebook, nbformat: 3 }, { ...notebook, cells: [null] },
    { ...notebook, cells: [{ ...cell, outputs: [null] }] }, { ...notebook, cells: [{ ...cell, source: [1] }] }]) {
    assert.equal(parseNotebook(JSON.stringify(data)), null)
  }
  assert.equal(parseNotebook('{'), null)
  assert.equal(pythonNotebook({ ...notebook, metadata: { kernelspec: { language: 'R' } } }), false)
  assert.equal(pythonNotebook({ ...notebook, metadata: { language_info: { name: 'julia' } } }), false)
})

test('renders only text and raster results, without HTML, scripts or external images', () => {
  assert.deepEqual(renderOutput({ data: { 'image/svg+xml': '<svg/>', 'text/html': '<script/>' } }), {})
  assert.deepEqual(renderOutput({ data: { 'image/png': 'https://example.test/a.png' } }), {})
  assert.equal(renderOutput({ data: { 'image/png': ['aG', 'k='] } }).image, 'data:image/png;base64,aGk=')
  assert.equal(renderOutput({ output_type: 'error', traceback: ['\x1b[31mBad\x1b[0m', 'line'] }).text, 'Bad\nline')
  assert.deepEqual(renderOutput({ output_type: 'stream', name: 'stderr', text: ['A', 'B'] }), { text: 'AB', error: true })
})
