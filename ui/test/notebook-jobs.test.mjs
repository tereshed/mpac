import test from 'node:test'
import assert from 'node:assert/strict'
import { NotebookJobs, documentKey } from '../src/notebook-jobs.ts'
import { projectFile, absoluteFile } from '../src/quick-files.ts'

const file = { project: 'p', root: 'r', path: 'slow.ipynb' }
const book = { cells: ['a','b'].map(source => ({ cell_type: 'code', source })) }
const base = { content: 'original', revision: 'v1', text: JSON.stringify(book) }
const result = { python: '/python', execution_count: 1, outputs: [{ text: '42' }], failed: false }
test('closing a view during Run all preserves results and reuses the same kernel on return', async () => {
  const calls = [], drafts = new Map(), pending = Promise.withResolvers()
  const jobs = new NotebookJobs(async request => {
    calls.push(request)
    if (request.action === 'start') return { id: 'one' }
    return request.source === 'a' ? pending.promise : result
  }, drafts)
  const unsubscribe = jobs.subscribe(() => {})
  const run = jobs.run(file, '', base, book, 'all')
  unsubscribe()
  await Promise.resolve()
  const key = documentKey(file)
  assert.equal(jobs.get(key).running, 0)
  assert.equal(await jobs.run(file, '', base, book, 1), undefined)
  pending.resolve(result)
  await run
  const draft = drafts.get(key)
  assert.equal(draft.revision, base.revision)
  assert.deepEqual(JSON.parse(draft.text).cells.map(c => c.outputs[0].text), ['42','42'])
  await jobs.run(file, '', draft, JSON.parse(draft.text), 1)
  assert.deepEqual(calls.map(c => c.action), ['start','run','run','run'])
  assert.equal(jobs.get(key).running, null)
  jobs.stop(key)
  assert.equal(calls.at(-1).id, 'one')
  assert.equal(jobs.list().length, 0)
})
test('Stop during startup disposes the late kernel, leaving another notebook and its draft intact', async () => {
  const pending = Promise.withResolvers(), stopped = [], drafts = new Map()
  const jobs = new NotebookJobs(async request => {
    if (request.action === 'start') return request.file === file ? pending.promise : { id: 'two' }
    if (request.action === 'stop') stopped.push(request.id)
    return result
  }, drafts)
  const other = { ...file, root: 'other' }
  const run = jobs.run(file, '', base, book, 0)
  jobs.stop(documentKey(file))
  await jobs.run(other, '', base, book, 1)
  pending.resolve({ id: 'one' })
  await run
  assert.deepEqual(stopped, ['one'])
  assert.equal(jobs.get(documentKey(other)).id, 'two')
  assert.deepEqual([...drafts.keys()], [documentKey(other)])
  jobs.clear()
  assert.deepEqual(stopped, ['one','two'])
})
test('stopped cell cannot overwrite a restarted run or continue the remaining queue', async () => {
  const pending = Promise.withResolvers(), drafts = new Map()
  let starts = 0, runs = 0
  const jobs = new NotebookJobs(async req => {
    if (req.action === 'start') return { id: String(++starts) }
    if (req.action === 'run') return ++runs === 1 ? pending.promise : result
  }, drafts)
  const late = jobs.run(file, '', base, book, 'all')
  await Promise.resolve()
  jobs.stop(documentKey(file))
  await jobs.run(file, '', base, book, 1)
  pending.resolve({ ...result, outputs: [] })
  await late
  assert.equal(runs, 2)
  assert.equal(jobs.get(documentKey(file)).id, '2')
  assert.equal(JSON.parse(drafts.get(documentKey(file)).text).cells[1].outputs[0].text,'42')
})
test('picker keeps literal names and resolves the most specific project folder', () => {
  const projects = [{ id:'p', roots:[{id:'one',path:'/code'}, {id:'two',path:'/code/a'}] }]
  const path = '/code/a/sample #42:13.ipynb'
  const selected = projectFile(path,projects)
  assert.equal(selected.root,'two')
  assert.equal(absoluteFile(selected,projects),path)
  assert.equal(projectFile('/code2/other.py',projects),undefined)
  assert.equal(projectFile('/code/../secret',projects),undefined)
})
