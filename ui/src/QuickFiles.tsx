import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, errorMessage } from './api'
import type { Project } from './api'
import { t } from './i18n.ts'
import { readPreference, savePreference } from './session-management'
import { useNotebookJobs } from './NotebookContext'
import { documentKey } from './notebook-jobs.ts'
import type { DocumentFile, NotebookJob } from './notebook-jobs.ts'
import { absoluteFile, projectFile } from './quick-files.ts'
import { readFileStatuses, useFileStatuses } from './file-status'
import EnvFilePicker from './EnvFilePicker'
import './quick-files.css'

const key = 'mpac-quick-files'
function savedFiles(): string[] {
  try {
    const paths = JSON.parse(readPreference(key, '[]'))
    return Array.isArray(paths) ? paths.filter(p => typeof p === 'string' && p.startsWith('/')) : []
  } catch { return [] }
}

function activeKernel(job: NotebookJob) {
  return job.running !== null || !!job.id
}

export type PickerState = 'closed' | 'picking' | 'busy'

export function NotebookTab({ selected, onSelect }: { selected: boolean; onSelect: () => void }) {
  const { entries } = useNotebookJobs()
  const count = entries.filter(activeKernel).length
  return <button type="button" className={selected ? 'active' : ''} aria-pressed={selected} onClick={onSelect}>
    <span aria-hidden="true">[ ]</span>{t('Ноутбуки')}{count > 0 && <span className="quick-count">{count}</span>}
  </button>
}

export default function QuickFiles({ token, projects, projectId, folder, onOpen, disabled, picker, setPicker, visible, openFileButton }: {
  picker: PickerState; setPicker: (state: PickerState) => void; visible: boolean; openFileButton: ReactNode
  token: string; projects: Project[]; projectId?: string; folder: string
  onOpen: (file: DocumentFile) => void; disabled: boolean
}) {
  const { jobs, entries } = useNotebookJobs()
  const [pins, setPins] = useState(savedFiles)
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

  const paths = entries.map(job => absoluteFile(job.file, projects)).filter((path): path is string => !!path)
  const statuses = useFileStatuses(token, visible ? [...pins, ...paths] : [])
  const persist = (paths: string[]) => { setPins(paths); savePreference(key, JSON.stringify(paths)) }
  const open = async (path: string, pin = false, pickedJob?: NotebookJob) => {
    if (busy || disabled) return
    setError(''); setPicker('busy')
    try {
      const [status] = await readFileStatuses(token, [path])
      if (status !== 'present') {
        setError(t(status === 'missing' ? 'Файл удалён' : 'Файл недоступен'))
        return
      }
      const file = pickedJob?.file ?? entries.find(entry => absoluteFile(entry.file, projects) === path)?.file
        ?? projectFile(path, projects, projectId)
        ?? await api<DocumentFile | null>(token, '/native/notebook', { action: 'selectfile', path })
      if (!file || !mounted.current) return
      if (pin && !pins.includes(path)) persist([path, ...pins])
      onOpen(file)
    } catch (e) { setError(errorMessage(e)) }
    finally { if (mounted.current) setPicker('closed') }
  }

  const running = entries.filter(activeKernel)
  const failed = entries.filter(job => {
    const path = absoluteFile(job.file, projects)
    return job.error && !activeKernel(job) && (!path || statuses.get(path) !== 'missing')
  })
  const listedPaths = new Set([...running, ...failed].map(job => absoluteFile(job.file, projects)))
  const pinned = pins.filter(path => statuses.has(path) && statuses.get(path) !== 'missing' && !listedPaths.has(path))
  const jobRow = (job: NotebookJob) => {
    const { file } = job
    const id = documentKey(file)
    const path = absoluteFile(file, projects)
    const presence = path ? statuses.get(path) : 'unavailable'
    const project = projects.find(project => project.id === file.project)
    const folder = project?.roots.find(root => root.id === file.root)
    const parent = file.path.split('/').slice(0, -1).join('/')
    const location = project
      ? [project.name, project.roots.length > 1 ? folder?.name : undefined, parent].filter(Boolean).join(' / ')
      : file.root.split('/').filter(Boolean).at(-1)
    const name = file.path.split('/').pop()
    const status = job.error ? t('Ошибка ядра') : !job.id ? t('Запуск ядра…') : job.running !== null
      ? t('Выполняется ячейка {p0}', { p0: job.running + 1 }) : t('Ядро запущено')
    const fileNotice = presence === 'missing' ? t('Файл удалён') : presence === 'unavailable' ? t('Файл недоступен') : ''
    const action = t(job.error ? 'Скрыть ошибку ядра' : 'Остановить ядро')
    return <li key={id} className="quick-row">
      <button type="button" className="quick-open" disabled={disabled || busy || !path || presence !== 'present'}
        title={path ?? file.path} onClick={() => { if (path) void open(path, false, job) }}>
        <i aria-hidden="true" className={job.error ? 'failed' : job.running !== null ? 'running' : 'idle'} />
        <span>{name}<small>{status}{fileNotice && ' · ' + fileNotice}</small>
          {location && <small className="quick-location">{location}</small>}</span>
      </button>
      <button type="button" className={job.error ? 'quick-remove' : 'quick-stop'}
        title={action} aria-label={action + ' · ' + (path ?? file.path)} onClick={() => jobs.stop(id)}>
        {job.error ? '×' : '■'}
      </button>
    </li>
  }
  return <>
    {error && <div role="alert" className="inline-error">{error}
      <button type="button" className="icon-button" aria-label={t('Закрыть')} onClick={() => setError('')}>×</button></div>}
    {visible && <section className="notebooks-pane" aria-label={t('Ноутбуки')}>
      <div className="notebooks-pane-toolbar">{openFileButton}</div>
      <section aria-label={t('Запущенные ноутбуки')}>
        <h2>{t('Запущенные ноутбуки')} <span className="quick-count">{running.length}</span></h2>
        {running.length ? <ul>{running.map(jobRow)}</ul> : <p>{t('Нет запущенных ноутбуков')}</p>}
      </section>
      {!!failed.length && <section aria-label={t('Ошибки ядер')}>
        <h2>{t('Ошибки ядер')}</h2>
        <ul>{failed.map(jobRow)}</ul>
      </section>}
      {!!pinned.length && <section aria-label={t('Закреплённые файлы')}>
        <h2>{t('Закреплённые файлы')}</h2>
        <ul>{pinned.map(path => <li key={path} className="quick-row">
          <button type="button" className="quick-open" disabled={disabled || busy || statuses.get(path) !== 'present'}
            title={path} onClick={() => void open(path)}>
            <span aria-hidden="true">{/\.ipynb$/i.test(path) ? '[ ]' : '≡'}</span>
            <span>{path.split('/').pop()}<small>{statuses.get(path) === 'unavailable' ? t('Файл недоступен') : path}</small></span>
          </button>
          <button type="button" className="quick-remove" title={t('Убрать из быстрого доступа')} aria-label={t('Убрать из быстрого доступа') + ' · ' + path}
            onClick={() => persist(pins.filter(p => p !== path))}>×</button>
        </li>)}</ul>
      </section>}
    </section>}
    {picker === 'picking' && createPortal(<EnvFilePicker mode="open" token={token} initialPath={folder}
      onClose={() => setPicker('closed')} onSelect={path => void open(path, true)} />, document.body)}
  </>
}
