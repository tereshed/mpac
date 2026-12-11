import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, errorMessage } from './api'
import type { Project } from './api'
import { t } from './i18n.ts'
import { readPreference, savePreference } from './session-management'
import { useNotebookJobs } from './NotebookContext'
import { documentKey } from './notebook-jobs.ts'
import type { DocumentFile } from './notebook-jobs.ts'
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
  const items = entries.map(job => ({ job, path: absoluteFile(job.file, projects) }))
  const other = pins.filter(p => !items.some(item => item.path === p))
  return <section className="quick-files" aria-label={t('Быстрый доступ к файлам')}>
    <button className="quick-add" type="button" disabled={busy || disabled} onClick={() => setPicker('picking')}
      aria-keyshortcuts="Meta+O"><span aria-hidden="true">＋</span>{t('Открыть файл')}<kbd>⌘O</kbd></button>
    {error && <div role="alert" className="inline-error">{error}</div>}
    {(!!items.length || !!other.length) && <div className="quick-list">
      {items.map(({ job, path }) => {
        const id = documentKey(job.file)
        const status = job.error ? t('Ошибка ядра') : job.running !== null ?
          t('Выполняется ячейка {p0}', { p0: job.running + 1 }) : t('Ядро запущено')
        return <div key={id} className="quick-row">
          <button type="button" className="quick-open" disabled={disabled || !path} title={path ?? job.file.path}
            onClick={() => onOpen(job.file)}>
            <i className={job.error ? 'failed' : job.running !== null ? 'running' : 'idle'} />
            <span>{job.file.path.split('/').pop()}<small>{status}</small></span>
          </button>
          <button type="button" className="quick-stop" title={t('Остановить ядро')} aria-label={t('Остановить ядро') + ' · ' + job.file.path}
            onClick={() => jobs.stop(id)}>■</button>
        </div>
      })}
      {other.map(path => <div key={path} className="quick-row">
        <button type="button" className="quick-open" disabled={disabled || busy} title={path} onClick={() => void open(path)}>
          <span aria-hidden="true">{/\.ipynb$/i.test(path) ? '[ ]' : '≡'}</span><span>{path.split('/').pop()}</span>
        </button>
        <button type="button" className="quick-remove" title={t('Убрать из быстрого доступа')} aria-label={t('Убрать из быстрого доступа') + ' · ' + path}
          onClick={() => persist(pins.filter(p => p !== path))}>×</button>
      </div>)}
    </div>}
    {picker === 'picking' && createPortal(<EnvFilePicker mode="open" token={token} initialPath={folder}
      onClose={() => setPicker('closed')} onSelect={path => void open(path, true)} />, document.body)}
  </section>
}
