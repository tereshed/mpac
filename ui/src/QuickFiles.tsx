import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, errorMessage } from './api'
import type { Project } from './api'
import { t } from './i18n.ts'
import { readPreference, savePreference } from './session-management'
import { useNotebookJobs } from './NotebookContext'
import { documentKey } from './notebook-jobs.ts'
import type { DocumentFile, NotebookJob } from './notebook-jobs.ts'
import { absoluteFile, projectFile } from './quick-files.ts'
import EnvFilePicker from './EnvFilePicker'
import './quick-files.css'

const key = 'mpac-quick-files'
function savedFiles(): string[] {
  try {
    const paths = JSON.parse(readPreference(key, '[]'))
    return Array.isArray(paths) ? paths.filter(p => typeof p === 'string' && p.startsWith('/')) : []
  } catch { return [] }
}

export type PickerState = 'closed' | 'picking' | 'busy'

export default function QuickFiles({ token, projects, projectId, folder, onOpen, disabled, picker, setPicker }: {
  picker: PickerState; setPicker: (state: PickerState) => void
  token: string; projects: Project[]; projectId?: string; folder: string
  onOpen: (file: DocumentFile) => void; disabled: boolean
}) {
  const { jobs, entries } = useNotebookJobs()
  const [pins, setPins] = useState(savedFiles)
  const [showRunning, setShowRunning] = useState(true)
  const runningListId = useId()
  const busy = picker === 'busy'
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      if (disabled || busy || event.repeat || !event.metaKey || event.shiftKey || event.altKey || event.code !== 'KeyO') return
      if (document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      setPicker('picking')
    }
    window.addEventListener('keydown', open, true)
    return () => window.removeEventListener('keydown', open, true)
  }, [busy, disabled, setPicker])

  const persist = (paths: string[]) => { setPins(paths); savePreference(key, JSON.stringify(paths)) }
  const open = async (path: string, pin = false) => {
    if (busy || disabled) return
    setError(''); setPicker('busy')
    try {
      const file = entries.find(entry => absoluteFile(entry.file, projects) === path)?.file
        ?? projectFile(path, projects, projectId)
        ?? await api<DocumentFile | null>(token, '/native/notebook', { action: 'selectfile', path })
      if (!file || !mounted.current) return
      if (pin && !pins.includes(path)) persist([path, ...pins])
      onOpen(file)
    } catch (e) { setError(errorMessage(e)) }
    finally { if (mounted.current) setPicker('closed') }
  }
  const running = entries.filter(job => job.running !== null || job.id)
  const failed = entries.filter(job => job.error && !job.id && job.running === null)
  const listedPaths = new Set([...running, ...failed].map(job => absoluteFile(job.file, projects)))
  const pinned = pins.filter(path => !listedPaths.has(path))
  const jobRow = (job: NotebookJob) => {
    const { file } = job
    const id = documentKey(file)
    const path = absoluteFile(file, projects)
    const project = projects.find(project => project.id === file.project)
    const folder = project?.roots.find(root => root.id === file.root)
    const parent = file.path.split('/').slice(0, -1).join('/')
    const location = project
      ? [project.name, project.roots.length > 1 ? folder?.name : undefined, parent].filter(Boolean).join(' / ')
      : file.root.split('/').filter(Boolean).at(-1)
    const name = file.path.split('/').pop()
    const status = job.error ? t('Ошибка ядра') : !job.id ? t('Запуск ядра…') : job.running !== null
      ? t('Выполняется ячейка {p0}', { p0: job.running + 1 }) : t('Ядро запущено')
    const action = t(job.error ? 'Скрыть ошибку ядра' : 'Остановить ядро')
    return <li key={id} className="quick-row">
      <button type="button" className="quick-open" disabled={disabled || busy || !path}
        title={path ?? file.path} onClick={() => onOpen(file)}>
        <i aria-hidden="true" className={job.error ? 'failed' : job.running !== null ? 'running' : 'idle'} />
        <span>{name}<small>{status}</small>{location && <small className="quick-location">{location}</small>}</span>
      </button>
      <button type="button" className={job.error ? 'quick-remove' : 'quick-stop'}
        title={action} aria-label={action + ' · ' + (path ?? file.path)} onClick={() => jobs.stop(id)}>
        {job.error ? '×' : '■'}
      </button>
    </li>
  }
  return <section className="quick-files" aria-label={t('Быстрый доступ к файлам')}>
    <button className="quick-add" type="button" disabled={busy || disabled} onClick={() => setPicker('picking')}
      aria-keyshortcuts="Meta+O"><span aria-hidden="true">＋</span>{t('Открыть файл')}<kbd>⌘O</kbd></button>
    {error && <div role="alert" className="inline-error">{error}</div>}
    <section className="quick-running" aria-label={t('Запущенные ноутбуки')}>
      <h2 className="quick-heading">
        {running.length ? <button type="button" aria-expanded={showRunning} aria-controls={runningListId}
          onClick={() => setShowRunning(value => !value)}>
          <span className="quick-disclosure" aria-hidden="true">{showRunning ? '⌄' : '›'}</span>
          {t('Запущенные ноутбуки')}<span className="quick-count">{running.length}</span>
        </button> : <span>{t('Запущенные ноутбуки')}<span className="quick-count">0</span></span>}
      </h2>
      {!!running.length && <ul className="quick-list" id={runningListId} hidden={!showRunning}>{running.map(jobRow)}</ul>}
    </section>
    {(!!failed.length || !!pinned.length) && <div className="quick-list quick-other">
      {!!failed.length && <section aria-label={t('Ошибки ядер')}>
        <h2 className="quick-heading"><span>{t('Ошибки ядер')}</span></h2>
        <ul>{failed.map(jobRow)}</ul>
      </section>}
      {!!pinned.length && <section aria-label={t('Закреплённые файлы')}>
        <h2 className="quick-heading"><span>{t('Закреплённые файлы')}</span></h2>
        <ul>{pinned.map(path => <li key={path} className="quick-row">
          <button type="button" className="quick-open" disabled={disabled || busy} title={path} onClick={() => void open(path)}>
            <span aria-hidden="true">{/\.ipynb$/i.test(path) ? '[ ]' : '≡'}</span><span>{path.split('/').pop()}</span>
          </button>
          <button type="button" className="quick-remove" title={t('Убрать из быстрого доступа')} aria-label={t('Убрать из быстрого доступа') + ' · ' + path}
            onClick={() => persist(pins.filter(p => p !== path))}>×</button>
        </li>)}</ul>
      </section>}
    </div>}
    {picker === 'picking' && createPortal(<EnvFilePicker mode="open" token={token} initialPath={folder}
      onClose={() => setPicker('closed')} onSelect={path => void open(path, true)} />, document.body)}
  </section>
}
