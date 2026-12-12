import { useEffect, useState, type ReactNode } from 'react'
import { api, errorMessage } from './api'
import { t } from './i18n.ts'
import { CodeInput } from './CodeText'
import NotebookEditor from './NotebookEditor'
import type { NotebookDraft } from './notebook.ts'
import { documentKey } from './notebook-jobs.ts'
import type { DocumentFile } from './notebook-jobs.ts'
import { absoluteFile } from './quick-files.ts'
import { useFileStatuses } from './file-status'
import { useNotebookJobs } from './NotebookContext'

type Content = { content: string; revision?: string } | { image: { media_type: string; data_base64: string } }

export default function StandaloneFile({ token, file, drafts, close, openFileButton }: {
  openFileButton: ReactNode
  token: string; file: DocumentFile; drafts: Map<string, NotebookDraft>; close: () => void
}) {
  const notebook = /\.ipynb$/i.test(file.path)
  const key = documentKey(file)
  const [data, setData] = useState<Content>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState(() => drafts.get(key))
  const fullPath = absoluteFile(file, [])
  const statuses = useFileStatuses(token, fullPath ? [fullPath] : [])
  const removed = !!fullPath && statuses.get(fullPath) === 'missing'
  const { jobs } = useNotebookJobs()
  const job = notebook ? jobs.get(key) : undefined
  const keepOpen = drafts.has(key) || !!job && (job.running !== null || !!job.id)
  useEffect(() => {
    if (removed && !keepOpen && !saving) close()
  }, [removed, keepOpen, saving, close])
  useEffect(() => {
    if (notebook) return
    const controller = new AbortController()
    api<Content>(token, '/native/notebook', { action: 'open', file }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)) })
    return () => controller.abort()
  }, [file, token, notebook])
  const save = async () => {
    if (!draft || saving || notebook || removed) return
    setSaving(true); setError('')
    try {
      const { revision } = await api<{ revision: string }>(token, '/native/notebook',
        { action: 'save', file, revision: draft.revision, content: draft.text })
      if (drafts.get(key) === draft) drafts.delete(key)
      setDraft(undefined); setData({ content: draft.text, revision })
    } catch (e) { setError(errorMessage(e)) }
    finally { setSaving(false) }
  }
  const label = notebook ? t('Закрыть ноутбук') : t('Закрыть файл')
  return <section className="loose-file" onKeyDown={event => {
    if (!notebook && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault(); void save()
    }
  }}>
    <div className="document-heading">
      <div className="document-title">
        <span className="mono" title={fullPath}>{file.path}</span>
        <button type="button" className="icon-button document-close" aria-label={label} title={label} onClick={close}>×</button>
      </div>
      {openFileButton}
      {!notebook && data && 'content' in data && data.revision &&
        <button className="button secondary compact" type="button" disabled={!draft || saving || removed} onClick={() => void save()}>{t('Сохранить файл')}{draft && ' •'}</button>}
    </div>
    {removed && !notebook && draft && <div role="status" className="notice">{t('Файл удалён. Черновик остался в редакторе.')}</div>}
    {error && <div role="alert" className="inline-error">{error}</div>}
    {notebook ? <NotebookEditor token={token} projectId="" rootId={file.root} path={file.path} draftKey={key} drafts={drafts} disabled={false} fileRemoved={removed} />
      : !data ? !error && <div className="empty-state">{t('Читаем файл…')}</div>
      : 'image' in data ? <img alt={file.path} src={'data:' + data.image.media_type + ';base64,' + data.image.data_base64} />
      : <CodeInput path={file.path} aria-label={file.path} spellCheck={false} wrap="off" value={draft?.text ?? data.content}
          readOnly={!data.revision || saving || removed} onChange={event => {
            if (!data.revision || saving || removed) return
            const text = event.target.value.replace(/\n/g, data.content.includes('\r\n') && !/(^|[^\r])\n/.test(data.content) ? '\r\n' : '\n')
            if (text === data.content) { drafts.delete(key); setDraft(undefined); return }
            const next = { content: data.content, revision: draft?.revision ?? data.revision, text }
            drafts.set(key, next); setDraft(next)
          }} />}
  </section>
}
