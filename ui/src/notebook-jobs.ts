import { executionIndices, lines } from './notebook.ts'
import type { Notebook, NotebookDraft, Result } from './notebook.ts'

export interface DocumentFile { project: string; root: string; path: string }
export function documentKey(file: DocumentFile) { return [file.project, file.root, file.path].join('\0') }
export interface NotebookJob {
  file: DocumentFile
  id: string
  python: string
  running: number | null
  error?: string
  missing?: boolean
}
type Request = <T>(body: unknown) => Promise<T>

// A run belongs to the authenticated workspace, not the editor that started it.
// Every completion checks its original job, including responses arriving after Stop.
export class NotebookJobs {
  private jobs = new Map<string, NotebookJob>()
  readonly scrollPositions = new Map<string, number>()
  private listeners = new Set<() => void>()
  private snapshot: readonly NotebookJob[] = []
  private request: Request
  private drafts: Map<string, NotebookDraft>

  constructor(request: Request, drafts: Map<string, NotebookDraft>) {
    this.request = request
    this.drafts = drafts
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  list = () => this.snapshot
  get(key: string) { return this.jobs.get(key) }
  private publish() {
    this.snapshot = [...this.jobs.values()].map(job => ({ ...job }))
    this.listeners.forEach(fn => fn())
  }
  private shutdown(id: string) {
    if (id) void this.request({ action: 'stop', id }).catch(() => {})
  }
  stop(key: string) {
    const job = this.jobs.get(key)
    if (!job) return
    this.jobs.delete(key)
    this.shutdown(job.id)
    this.publish()
  }
  clear() {
    for (const job of this.jobs.values()) this.shutdown(job.id)
    this.scrollPositions.clear()
    this.jobs.clear()
    this.publish()
  }

  async run(file: DocumentFile, environment: string, base: NotebookDraft, book: Notebook, target: number | 'all') {
    const key = documentKey(file)
    const previous = this.jobs.get(key)
    const indices = executionIndices(book.cells, target)
    if (!indices.length || (previous && previous.running !== null)) return
    const job: NotebookJob = { file, running: indices[0], id: previous?.id || '', python: previous?.python || '' }
    this.jobs.set(key, job)
    this.publish()
    const active = () => this.jobs.get(key) === job
    const cells = [...book.cells]
    try {
      if (!job.id) {
        const { id } = await this.request<{ id: string }>({ action: 'start', file, environment: environment || null })
        if (!active()) { this.shutdown(id); return }
        job.id = id
      }
      for (const index of indices) {
        if (!active()) return
        job.running = index
        this.publish()
        const result = await this.request<Result>({ action: 'run', id: job.id, source: lines(cells[index].source) })
        if (!active()) return
        if (result.error) {
          job.missing = result.error === 'missing'
          job.python = result.python
          throw new Error(result.error)
        }
        job.python = result.python
        cells[index] = { ...cells[index], outputs: result.outputs, execution_count: result.execution_count }
        const text = JSON.stringify({ ...book, cells }, null, 1) + '\n'
        this.drafts.set(key, { ...base, text })
        if (result.failed) return { index, failed: true, cells }
      }
      return { index: indices[indices.length - 1], failed: false, cells }
    } catch (error) {
      if (!active()) return
      this.shutdown(job.id)
      job.id = ''
      job.error = error instanceof Error ? error.message : String(error)
    } finally {
      if (active()) { job.running = null; this.publish() }
    }
  }
}
