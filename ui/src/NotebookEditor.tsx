import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ApiError, api, errorMessage } from './api'
import { t } from './i18n.ts'
import { lines, newCell, notebookEnterAction, parseNotebook, pythonNotebook, renderOutput, withSource } from './notebook.ts'
import type { Cell, Notebook, NotebookDraft } from './notebook.ts'
import { CodeInput } from './CodeText'
import KernelPicker, { kernelPreference } from './KernelPicker'
import { readPreference } from './session-management'
import { useNotebookJobs } from './NotebookContext'
import { cellCommand, changeCells, commentShortcut, togglePythonComment, type CellAction, type Removed } from './notebook-commands.ts'
import { NotebookHelp, NotebookTools } from './NotebookTools'
import Modal from './Modal'
import './notebook.css'

interface Props {
  token: string
  projectId: string
  rootId: string
  path: string
  drafts: Map<string, NotebookDraft>
  draftKey: string
  disabled: boolean
  fileRemoved?: boolean
}

function Output({ cell }: { cell: Cell }) {
  return cell.outputs?.map((out, index) => {
    const { image, text, error } = renderOutput(out)
    if (image) return <img key={index} src={image} alt={t('График из ячейки')} />
    return <pre key={index} className={error ? 'nb-error' : ''}>{text ?? t('Формат вывода не поддерживается')}</pre>
  })
}

export default function NotebookEditor({ token, projectId, rootId, path, drafts, draftKey, disabled, fileRemoved = false }: Props) {
  const file = useMemo(() => ({ project: projectId, root: rootId, path }), [projectId, rootId, path])
  const [base, setBase] = useState<NotebookDraft>()
  const { jobs } = useNotebookJobs()
  const job = jobs.get(draftKey)
  const draft = drafts.get(draftKey)
  const [lastEdit, setLastEdit] = useState<{ draft: NotebookDraft; book: Notebook }>()
  const book = useMemo(() => {
    if (!base) return null
    if (lastEdit && lastEdit.draft === draft) return lastEdit.book
    return parseNotebook((draft ?? base).text)
  }, [base, draft, lastEdit])
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [discardError, setDiscardError] = useState('')
  const [discarding, setDiscarding] = useState(false)
  const discardRequest = useRef<AbortController | null>(null)
  const running = job?.running ?? null
  const [markdownEdit, setMarkdownEdit] = useState<number | null>(null)
  const [environment, setEnvironment] = useState(() => readPreference(kernelPreference(file), ''))
  const missing = !!job?.missing
  const python = job?.id ? job.python : ''
  const jobError = missing ? t('Установите пакеты для ядра') + ' · ' + job?.python + ' -m pip install ipykernel jupyter_client' : job?.error
  const list = useRef<HTMLDivElement>(null)
  const request = <T,>(body: unknown, signal?: AbortSignal) => api<T>(token, '/native/notebook', body, signal)
  const reset = () => {
    jobs.stop(draftKey)
    setError('')
  }

  useEffect(() => {
    const abort = new AbortController()
    setError(''); setSaved(false)
    if (fileRemoved) {
      setConfirmDiscard(false)
      const draft = drafts.get(draftKey)
      if (draft) setBase(draft)
      return
    }
    request<{ content: string; revision: string }>({ action: 'open', file }, abort.signal)
      .then(data => {
        if (abort.signal.aborted) return
        const draft = drafts.get(draftKey)
        const current = draft || { ...data, text: data.content }
        setBase(current)
        if (draft && draft.content !== data.content) setError(t('Файл изменился на диске. Черновик сохранён.'))
      })
      .catch(e => { if (!abort.signal.aborted) setError(errorMessage(e)) })
    return () => {
      abort.abort()
      discardRequest.current?.abort()
    }
  }, [file, token, draftKey, drafts, fileRemoved])

  const loaded = !!book
  useLayoutEffect(() => {
    const pane = list.current
    if (!pane || !loaded) return
    pane.scrollTop = jobs.scrollPositions.get(draftKey) ?? 0
    return () => { jobs.scrollPositions.set(draftKey, pane.scrollTop) }
  }, [jobs, draftKey, loaded])

  const dirty = drafts.has(draftKey)
  const busy = saving || discarding || running !== null || disabled || fileRemoved
  const valid = book && pythonNotebook(book)
  const update = (cells: Cell[]) => {
    if (!book || !base) return
    const next = { ...book, cells }
    const text = JSON.stringify(next, null, 1) + '\n'
    const edited = { ...base, text }
    drafts.set(draftKey, edited)
    setLastEdit({ draft: edited, book: next }); setSaved(false)
  }
  const save = async () => {
    const draft = drafts.get(draftKey)
    if (!draft || busy) return
    if (new TextEncoder().encode(draft.text).length > 16 * 1024 * 1024) {
      setError(t('Файл превышает 16 МиБ')); return
    }
    setSaving(true); setError('')
    try {
      const write = (revision: string) => request<{ revision: string }>({ action: 'save', file, revision, content: draft.text })
      const { revision } = await write(draft.revision).catch(async failure => {
        if (!(failure instanceof ApiError) || failure.status !== 409) throw failure
        // macOS may change file-provider attributes without changing the bytes.
        // Retry once, still using a revision-checked atomic write.
        const disk = await request<{ content: string; revision: string }>({ action: 'open', file })
        if (disk.content !== draft.content) throw failure
        return write(disk.revision)
      })
      if (drafts.get(draftKey) === draft) drafts.delete(draftKey)
      setBase({ ...draft, content: draft.text, revision }); setSaved(true)
    } catch (e) { setError(errorMessage(e)) }
    finally { setSaving(false) }
  }
  const [selected, select] = useState(0)
  const [clipboard, copy] = useState<Cell>()
  const [removed, setRemoved] = useState<Removed[]>([])
  const [help, setHelp] = useState(false)
  const firstD = useRef<number | null>(null)
  const [target, focus] = useState<{ index: number; edit?: boolean }>()
  const active = Math.min(selected, Math.max(0, (book?.cells.length ?? 0) - 1))
  const current = book?.cells[active]

  // Wait for inserted cells and rendered Markdown before restoring keyboard focus.
  useLayoutEffect(() => {
    if (!target) return
    const element = list.current?.children[target.index]
    if (element instanceof HTMLElement) {
      const control = target.edit ? element.querySelector('textarea') ?? element : element
      control.focus({ preventScroll: true })
      element.scrollIntoView({ block: 'nearest' })
    }
    focus(undefined)
  }, [target])

  const apply = (action: CellAction, index = active) => {
    if (busy || !book) return
    const cell = book.cells[index]
    if (action === 'code' && cell?.attachments && !window.confirm(t('Преобразовать в код и удалить вложения из ячейки?'))) return
    const next = changeCells(book.cells, index, action, clipboard, removed.at(-1))
    if (!next) return
    if (action === 'copy' || action === 'cut') copy(cell)
    if (action === 'cut' || action === 'delete') setRemoved([...removed.slice(-19), { cell, index }])
    if (action === 'restore') setRemoved(removed.slice(0, -1))
    if (next.cells !== book.cells) update(next.cells)
    setMarkdownEdit(null)
    focus({ index: next.index })
  }
  const add = (kind: 'code' | 'markdown', index: number, cells: Cell[]) => {
    const next = [...cells]
    next.splice(index, 0, newCell(kind))
    update(next)
    setMarkdownEdit(kind === 'markdown' ? index : null)
    focus({ index, edit: true })
  }
  const advanceFrom = (index: number, cells: Cell[], insert: boolean) => {
    if (insert || index === cells.length - 1) add('code', index + 1, cells)
    else focus({ index: index + 1, edit: true })
  }
  const run = async (target: number | 'all', mode: 'advance' | 'stay' | 'insert' = 'stay') => {
    if (busy || !book || !base) return
    if (target !== 'all' && book.cells[target]?.cell_type !== 'code') {
      setMarkdownEdit(null)
      if (mode === 'stay') focus({ index: target })
      else advanceFrom(target, book.cells, mode === 'insert')
      return
    }
    if (!valid) return
    setError(''); setSaved(false)
    const result = await jobs.run(file, environment, base, book, target)
    if (!result || !list.current) return
    const element = list.current.children[result.index]
    if (result.failed) element?.scrollIntoView({ block: 'nearest' })
    else if (mode !== 'stay' && element?.contains(document.activeElement)) {
      advanceFrom(result.index, result.cells, mode === 'insert')
    }
  }

  const discardDraft = async () => {
    const draft = drafts.get(draftKey)
    if (!draft || busy || discardRequest.current) return
    const abort = new AbortController()
    discardRequest.current = abort
    setDiscarding(true)
    setDiscardError('')
    try {
      const disk = await request<{ content: string; revision: string }>({ action: 'open', file }, abort.signal)
      if (abort.signal.aborted) return
      if (!parseNotebook(disk.content)) {
        setDiscardError(t('Не удалось прочитать ноутбук Jupyter 4. Проверьте JSON в исходнике.'))
        return
      }
      if (drafts.get(draftKey) !== draft) {
        setDiscardError(t('Черновик изменился. Подтвердите сброс ещё раз.'))
        return
      }
      drafts.delete(draftKey)
      setBase({ ...disk, text: disk.content })
      setLastEdit(undefined)
      setSaved(false)
      setError('')
      setMarkdownEdit(null)
      setRemoved([])
      select(0)
      list.current?.scrollTo(0, 0)
      setConfirmDiscard(false)
    } catch (failure) {
      if (!abort.signal.aborted) setDiscardError(errorMessage(failure))
    } finally {
      discardRequest.current = null
      setDiscarding(false)
    }
  }

  const hasCode = book?.cells.some(cell => cell.cell_type === 'code')
  return <section className="notebook" onKeyDown={e => {
    if (e.currentTarget.contains(e.target as Node) && (e.metaKey || e.ctrlKey) && (e.code === 'KeyS' || e.key.toLowerCase() === 's')) { e.preventDefault(); void save() }
  }}>
    {help && <NotebookHelp close={() => setHelp(false)} />}
    {confirmDiscard && !fileRemoved && createPortal(<Modal title={t('Сбросить черновик')}
      subtitle={t('Откроется версия с диска. Несохранённые правки и вывод ячеек будут отброшены.')}
      busy={discarding} onClose={() => setConfirmDiscard(false)}>
      {discardError && <p className="inline-error" role="alert">{discardError}</p>}
      <div className="modal-actions">
        <button type="button" className="button secondary" onClick={() => setConfirmDiscard(false)} disabled={discarding}>{t('Отмена')}</button>
        <button type="button" className="button danger" onClick={() => void discardDraft()} disabled={busy || !dirty}>
          {t(discarding ? 'Читаем файл…' : 'Сбросить черновик')}
        </button>
      </div>
    </Modal>, document.body)}
    {book && <div className="nb-toolbar" onKeyDown={e => {
      // Modified Enter is reserved for cells, even when Run all has focus.
      if (notebookEnterAction(e.nativeEvent)) { e.preventDefault(); e.stopPropagation() }
    }}>
      <button className="button primary compact" disabled={busy || !current || (current.cell_type === 'code' && !valid)}
        title={t('Выполнить без перехода') + ' (⌘/Ctrl+Enter)'} onClick={() => { focus({ index: active }); void run(active) }}>▶ {t('Выполнить ячейку')}</button>
      {running !== null ? <button className="button secondary compact nb-stop" onClick={reset}>■ {t('Остановить ядро')}</button>
        : <button className="button secondary compact" disabled={busy || !valid || !hasCode} onClick={() => void run('all')}>▶ {t('Выполнить все')}</button>}
      <button className="button secondary compact" disabled={busy} title={t('Код') + ' (B)'} onClick={() => add('code', current ? active + 1 : 0, book.cells)}>+ {t('Код')}</button>
      <button className="button secondary compact" disabled={busy} onClick={() => add('markdown', current ? active + 1 : 0, book.cells)}>+ Markdown</button>
      <NotebookTools cell={current} first={active === 0} last={active >= book.cells.length - 1}
        busy={busy} canPaste={!!clipboard} canRestore={!!removed.length} apply={apply} />
      <button className="button secondary compact" disabled={busy || !dirty} onClick={() => void save()}>{t('Сохранить файл')}{dirty ? ' •' : ''}</button>
      {python && running === null && <button className="button secondary compact" onClick={reset}>■ {t('Остановить ядро')}</button>}
      <KernelPicker token={token} file={file} disabled={busy} active={!!python} prefix={environment} missing={missing}
        onChange={value => { reset(); setEnvironment(value) }} />
      {dirty && <button type="button" className="button secondary compact" aria-haspopup="dialog" disabled={busy}
        onClick={() => { setDiscardError(''); setConfirmDiscard(true) }}>{t('Сбросить черновик')}</button>}
    </div>}
    {fileRemoved && <div role="status" className="notice">
      {t(dirty ? 'Файл удалён. Черновик остался в редакторе.' : 'Файл удалён')}
      {!book && !!job?.id && <button className="button secondary compact nb-stop" onClick={reset}>{t('Остановить ядро')}</button>}
    </div>}
    {!fileRemoved && error && <div role="alert" className="inline-error">{error}</div>}
    {jobError && <div role="alert" className="inline-error">{t(jobError)}</div>}
    {!base && !error && !fileRemoved && <div className="empty-state">{t('Читаем файл…')}</div>}
    {base && !book && <div className="notice">{t('Не удалось прочитать ноутбук Jupyter 4. Проверьте JSON в исходнике.')}</div>}
    {book && <>
      <div className="nb-state" role="status" title={python}>
        <span>{!valid ? t('Выполнение доступно только для Python') : running !== null ? t('Выполняется ячейка {p0}', { p0: running + 1 }) :
          python ? '● ' + python : t('Запускайте только доверенный код. Он выполняется на этом Mac.')}</span>
        {saved && <span>{t('Файл сохранён')}</span>}
        {current && <span>{t('Ячейка {p0}', { p0: active + 1 })} / {book.cells.length}</span>}
        <button type="button" className="nb-help" onClick={() => setHelp(true)} aria-haspopup="dialog"
          title={t('Горячие клавиши ноутбука') + ' (H)'}>⌨ {t('Сочетания клавиш')}</button>
      </div>
      <div className="nb-list" ref={list} onBlur={() => { firstD.current = null }}
        onKeyDown={e => {
          const el = e.target as HTMLElement
          const group = el.closest<HTMLElement>('.nb-cell')
          if (!group || e.nativeEvent.isComposing || e.keyCode === 229) return
          const i = Number(group.dataset.index)
          const pending = firstD.current !== null && e.timeStamp - firstD.current < 600
          firstD.current = null
          const mode = notebookEnterAction(e.nativeEvent)
          if (mode) {
            e.preventDefault(); e.stopPropagation()
            if (!e.repeat && book.cells[i]) void run(i, mode)
            return
          }
          if (e.key === 'Escape') {
            e.preventDefault(); e.stopPropagation()
            group.focus({ preventScroll: true })
            return
          }
          if (el !== group) return
          const command = cellCommand(e.nativeEvent, pending)
          if (!command) return
          e.preventDefault(); e.stopPropagation()
          if (e.repeat && command !== 'prev' && command !== 'next') return
          if (command === 'help') { setHelp(true); return }
          if (busy) return
          if (command === 'firstD') { firstD.current = e.timeStamp; return }
          if (command === 'edit') {
            if (!book.cells.length) add('code', 0, [])
            else {
              setMarkdownEdit(book.cells[i].cell_type === 'markdown' ? i : null)
              focus({ index: i, edit: true })
            }
            return
          }
          apply(command, i)
        }}>
        {!book.cells.length && <div className="nb-cell" data-index={0} tabIndex={0}>
          <button className="nb-empty" disabled={busy} onClick={() => add('code', 0, [])}>+ {t('Код')}</button>
        </div>}
        {book.cells.map((cell, i) => {
          const isCode = cell.cell_type === 'code'
          const markdown = cell.cell_type === 'markdown'
          const source = lines(cell.source)
          const executing = running === i
          const showOutput = isCode && !executing && !!cell.outputs?.length
          const cellAction = t(executing ? 'Остановить и сбросить ядро' : 'Выполнить ячейку')
          return <div key={cell.id || i} data-index={i} className={'nb-cell' + (executing ? ' nb-running' : '') + (active === i ? ' nb-active' : '')}
            role="group" aria-label={t('Ячейка {p0}', { p0: i + 1 })} tabIndex={active === i ? 0 : -1}
            onFocus={() => select(i)}
            onClick={e => {
              if (e.target instanceof Element && !e.target.closest('textarea,button')) e.currentTarget.focus({ preventScroll: true })
            }}>
            <div className="nb-gutter">
              {isCode ? <>
                <button type="button" className={executing ? 'nb-play nb-stop' : 'nb-play'}
                  disabled={!executing && (busy || !valid)}
                  title={executing ? cellAction : cellAction + ' (Shift+Enter)'} aria-label={cellAction}
                  aria-keyshortcuts={executing ? undefined : 'Shift+Enter'}
                  onClick={executing ? reset : () => { focus({ index: i, edit: true }); void run(i) }}>
                  {executing ? '■' : '▶'}
                </button>
                <span>[{executing ? '*' : cell.execution_count ?? ' '}]</span>
              </> : <span>{markdown ? 'M↓' : 'Raw'}</span>}
            </div>
            <div className="nb-content">
              {markdown && markdownEdit !== i ?
                <div className="markdown" onDoubleClick={() => { if (!busy) { setMarkdownEdit(i); focus({ index: i, edit: true }) } }}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{ img: ({alt}) => <span>{alt}</span>, a: ({children}) => <span>{children}</span> }}>{source}</ReactMarkdown>
                </div> :
                <CodeInput path={isCode && valid ? 'cell.py' : ''} aria-label={t('Ячейка {p0}', { p0: i + 1 })} value={source} spellCheck={false} autoCorrect="off" autoCapitalize="off"
                  readOnly={busy} wrap="off" rows={Math.min(24, Math.max(2, source.split('\n').length))}
                  onChange={e => update(book.cells.map((c, j) => i === j ? withSource(c, e.target.value) : c))}
                  onKeyDown={e => {
                    if (busy || e.nativeEvent.isComposing) return
                    if (isCode && valid && commentShortcut(e.nativeEvent)) {
                      e.preventDefault()
                      e.stopPropagation()
                      if (e.repeat) return
                      const el = e.currentTarget
                      const direction = el.selectionDirection
                      const edit = togglePythonComment(el.value, el.selectionStart, el.selectionEnd)
                      if (edit.replacement === el.value.slice(edit.from, edit.to)) return
                      // WebKit's native insertion keeps the whole edit in one undo step.
                      el.setSelectionRange(edit.from, edit.to)
                      if (!document.execCommand('insertText', false, edit.replacement)) {
                        el.setRangeText(edit.replacement, edit.from, edit.to)
                        update(book.cells.map((c, j) => i === j ? withSource(c, el.value) : c))
                      }
                      el.setSelectionRange(edit.selectionStart, edit.selectionEnd, direction)
                      return
                    }
                    if (e.key === 'Tab' && !e.shiftKey && isCode) {
                      e.preventDefault()
                      const el = e.currentTarget
                      el.setRangeText('    ', el.selectionStart, el.selectionEnd, 'end')
                      update(book.cells.map((c, j) => i === j ? withSource(c, el.value) : c))
                    }
                  }} />}
              {showOutput && <div className="nb-output"><Output cell={cell} /></div>}
            </div>
            <div className="nb-tools">
              {markdown && <button disabled={busy} title={t('Редактировать Markdown')} onClick={() => { setMarkdownEdit(markdownEdit === i ? null : i); focus({ index: i, edit: true }) }}>{markdownEdit === i ? '✓' : '✎'}</button>}
              {showOutput && <button disabled={busy} title={t('Очистить вывод')} onClick={() => update(book.cells.map((c, j) => i === j ? { ...c, outputs: [], execution_count: null } : c))}>⌫</button>}
              <button disabled={busy} title={t('Удалить ячейку')} onClick={() => {
                if (window.confirm(t('Удалить ячейку?'))) apply('delete', i)
              }}>×</button>
            </div>
          </div>
        })}
      </div>
    </>}
  </section>
}
