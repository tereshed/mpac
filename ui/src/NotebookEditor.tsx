import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ApiError, api, errorMessage } from './api'
import { t } from './i18n.ts'
import { executionIndices, lines, newCell, notebookEnterAction, parseNotebook, pythonNotebook, renderOutput, withSource } from './notebook.ts'
import type { Cell, Notebook, NotebookDraft, Result } from './notebook.ts'
import { CodeInput } from './CodeText'
import KernelPicker, { kernelPreference } from './KernelPicker'
import { readPreference } from './session-management'
import './notebook.css'

interface Props {
  token: string
  projectId: string
  rootId: string
  path: string
  drafts: Map<string, NotebookDraft>
  draftKey: string
  disabled: boolean
}

function Output({ cell }: { cell: Cell }) {
  return cell.outputs?.map((out, index) => {
    const { image, text, error } = renderOutput(out)
    if (image) return <img key={index} src={image} alt={t('График из ячейки')} />
    return <pre key={index} className={error ? 'nb-error' : ''}>{text ?? t('Формат вывода не поддерживается')}</pre>
  })
}

export default function NotebookEditor({ token, projectId, rootId, path, drafts, draftKey, disabled }: Props) {
  const file = useMemo(() => ({ project: projectId, root: rootId, path }), [projectId, rootId, path])
  const [base, setBase] = useState<NotebookDraft>()
  const [book, setBook] = useState<Notebook | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [reload, setReload] = useState(0)
  const [running, setRunning] = useState<number | null>(null)
  const [markdownEdit, setMarkdownEdit] = useState<number | null>(null)
  const [environment, setEnvironment] = useState(() => readPreference(kernelPreference(file), ''))
  const [missing, setMissing] = useState(false)
  const [python, setPython] = useState('')
  const kernel = useRef('')
  const generation = useRef(0)
  const list = useRef<HTMLDivElement>(null)
  const request = <T,>(body: unknown, signal?: AbortSignal) => api<T>(token, '/native/notebook', body, signal)
  const stop = () => {
    generation.current++
    const id = kernel.current
    kernel.current = ''
    if (id) void request({ action: 'stop', id }).catch(() => {})
  }
  const reset = () => {
    stop()
    setRunning(null); setPython(''); setError('')
  }

  useEffect(() => {
    const abort = new AbortController()
    setError(''); setSaved(false)
    request<{ content: string; revision: string }>({ action: 'open', file }, abort.signal)
      .then(data => {
        if (abort.signal.aborted) return
        const draft = reload === 0 && drafts.get(draftKey)
        if (!draft) drafts.delete(draftKey)
        const current = draft || { ...data, text: data.content }
        setBase(current); setBook(parseNotebook(current.text))
        if (draft && draft.content !== data.content) setError(t('Файл изменился на диске. Черновик сохранён.'))
      })
      .catch(e => { if (!abort.signal.aborted) setError(errorMessage(e)) })
    return () => { abort.abort(); stop() }
  }, [file, token, draftKey, drafts, reload])

  const dirty = drafts.has(draftKey)
  const busy = saving || running !== null || disabled
  const valid = book && pythonNotebook(book)
  const update = (cells: Cell[]) => {
    if (!book || !base) return
    const next = { ...book, cells }
    const text = JSON.stringify(next, null, 1) + '\n'
    drafts.set(draftKey, { ...base, text })
    setBook(next); setSaved(false)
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
  // Wait for React to commit new cells and rendered Markdown before focusing.
  // Never send the next Enter to an edit or delete button.
  const [focusIndex, focus] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (focusIndex === null) return
    const element = list.current?.children[focusIndex]
    if (element instanceof HTMLElement) {
      const control = element.querySelector('textarea') ?? element
      control.focus({ preventScroll: true })
      element.scrollIntoView({ block: 'nearest' })
    }
    focus(null)
  }, [focusIndex])
  const advanceFrom = (index: number, cells: Cell[]) => {
    if (index === cells.length - 1) update([...cells, newCell('code')])
    focus(index + 1)
  }
  const run = async (target: number | 'all', advance = false) => {
    if (busy || !book || !valid) return
    const indices = executionIndices(book.cells, target)
    if (!indices.length) return
    const epoch = ++generation.current
    const cells = [...book.cells]
    setError(''); setMissing(false); setRunning(indices[0])
    try {
      if (!kernel.current) {
        const { id } = await request<{ id: string }>({ action: 'start', file, environment: environment || null })
        if (generation.current !== epoch) { void request({ action: 'stop', id }).catch(() => {}); return }
        kernel.current = id
      }
      for (const index of indices) {
        setRunning(index)
        const result = await request<Result>({ action: 'run', id: kernel.current, source: lines(cells[index].source) })
        if (generation.current !== epoch) return
        if (result.error) {
          setMissing(result.error === 'missing')
          const message = result.error === 'missing' ? t('Установите пакеты для ядра') + ' · ' + result.python + ' -m pip install ipykernel jupyter_client' : result.error
          throw new Error(message)
        }
        setPython(result.python)
        cells[index] = { ...cells[index], outputs: result.outputs, execution_count: result.execution_count }
        update([...cells])
        if (result.failed) { list.current?.children[index]?.scrollIntoView({ block: 'nearest' }); break }
        // A slow cell must not steal typing focus back from the terminal.
        if (advance && list.current?.children[index]?.contains(document.activeElement)) advanceFrom(index, cells)
      }
    } catch (e) {
      if (generation.current === epoch) { reset(); setError(errorMessage(e)) }
    } finally { if (generation.current === epoch) setRunning(null) }
  }

  const add = (kind: 'code' | 'markdown') => {
    if (!book) return
    update([...book.cells, newCell(kind)])
    setMarkdownEdit(kind === 'markdown' ? book.cells.length : null)
    focus(book.cells.length)
  }
  const hasCode = book?.cells.some(cell => cell.cell_type === 'code')
  return <section className="notebook" onKeyDown={e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save() }
  }}>
    {book && <div className="nb-toolbar" onKeyDown={e => {
      // Modified Enter is reserved for cells, even when Run all has focus.
      if (notebookEnterAction(e.nativeEvent)) { e.preventDefault(); e.stopPropagation() }
    }}>
      {running !== null ? <button className="button secondary compact nb-stop" onClick={reset}>■ {t('Остановить и сбросить ядро')}</button>
        : <button className="button primary compact" disabled={busy || !valid || !hasCode} onClick={() => void run('all')}>▶ {t('Выполнить все')}</button>}
      <button className="button secondary compact" disabled={busy} onClick={() => add('code')}>+ {t('Код')}</button>
      <button className="button secondary compact" disabled={busy} onClick={() => add('markdown')}>+ Markdown</button>
      <button className="button secondary compact" disabled={busy || !dirty} onClick={() => void save()}>{t('Сохранить файл')}{dirty ? ' •' : ''}</button>
      {python && running === null && <button className="button secondary compact" onClick={reset}>↻ {t('Сбросить ядро')}</button>}
      <KernelPicker token={token} file={file} disabled={busy} active={!!python} prefix={environment} missing={missing}
        onChange={value => { reset(); setMissing(false); setEnvironment(value) }} />
      {dirty && <button className="nb-link" disabled={busy} onClick={() => {
        if (window.confirm(t('Сбросить черновик и открыть текущую версию файла?'))) {
          reset(); setMarkdownEdit(null); setReload(v => v + 1)
        }
      }}>{t('Сбросить черновик')}</button>}
    </div>}
    {error && <div role="alert" className="inline-error">{error}</div>}
    {!base && !error && <div className="empty-state">{t('Читаем файл…')}</div>}
    {base && !book && <div className="notice">{t('Не удалось прочитать ноутбук Jupyter 4. Проверьте JSON в исходнике.')}</div>}
    {book && <>
      <div className="nb-state" role="status" title={python}>
        <span>{!valid ? t('Выполнение доступно только для Python') : running !== null ? t('Выполняется ячейка {p0}', { p0: running + 1 }) :
          python ? '● ' + python : t('Запускайте только доверенный код. Он выполняется на этом Mac.')}</span>
        {saved && <span>{t('Файл сохранён')}</span>}
        <span>Shift+Enter · {t('Выполнить ячейку')}</span>
      </div>
      <div className="nb-list" ref={list}>
        {book.cells.map((cell, i) => {
          const isCode = cell.cell_type === 'code'
          const markdown = cell.cell_type === 'markdown'
          const source = lines(cell.source)
          return <div key={cell.id || i} className={'nb-cell' + (running === i ? ' nb-running' : '')}
            role="group" aria-label={t('Ячейка {p0}', { p0: i + 1 })} tabIndex={markdown && markdownEdit !== i ? 0 : -1}
            onClick={e => {
              if (e.target instanceof Element && !e.target.closest('textarea,button')) e.currentTarget.focus({ preventScroll: true })
            }}
            onKeyDown={e => {
              const action = notebookEnterAction(e.nativeEvent)
              if (!action) return
              e.preventDefault()
              e.stopPropagation()
              if (busy || e.repeat) return
              if (isCode) { void run(i, action === 'advance'); return }
              if (markdown) setMarkdownEdit(null)
              if (action === 'advance') advanceFrom(i, book.cells)
              else focus(i)
            }}>
            <div className="nb-gutter">
              {isCode ? <><button className="nb-play" disabled={busy || !valid} title={t('Выполнить ячейку') + ' (Shift+Enter)'} aria-keyshortcuts="Shift+Enter" aria-label={t('Выполнить ячейку')}
                onClick={() => { focus(i); void run(i) }}>▶</button>
                <span>[{running === i ? '*' : cell.execution_count ?? ' '}]</span></> : <span>{markdown ? 'M↓' : 'Raw'}</span>}
            </div>
            <div className="nb-content">
              {markdown && markdownEdit !== i ?
                <div className="markdown" onDoubleClick={() => { if (!busy) { setMarkdownEdit(i); focus(i) } }}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{ img: ({alt}) => <span>{alt}</span>, a: ({children}) => <span>{children}</span> }}>{source}</ReactMarkdown>
                </div> :
                <CodeInput path={isCode && valid ? 'cell.py' : ''} aria-label={t('Ячейка {p0}', { p0: i + 1 })} value={source} spellCheck={false} autoCorrect="off" autoCapitalize="off"
                  readOnly={busy} wrap="off" rows={Math.min(24, Math.max(2, source.split('\n').length))}
                  onChange={e => update(book.cells.map((c, j) => i === j ? withSource(c, e.target.value) : c))}
                  onKeyDown={e => {
                    if (busy || e.nativeEvent.isComposing) return
                    if (e.key === 'Tab' && !e.shiftKey && isCode) {
                      e.preventDefault()
                      const el = e.currentTarget
                      el.setRangeText('    ', el.selectionStart, el.selectionEnd, 'end')
                      update(book.cells.map((c, j) => i === j ? withSource(c, el.value) : c))
                    }
                  }} />}
              {isCode && !!cell.outputs?.length && <div className="nb-output"><Output cell={cell} /></div>}
            </div>
            <div className="nb-tools">
              {markdown && <button disabled={busy} title={t('Редактировать Markdown')} onClick={() => { setMarkdownEdit(markdownEdit === i ? null : i); focus(i) }}>{markdownEdit === i ? '✓' : '✎'}</button>}
              {isCode && !!cell.outputs?.length && <button disabled={busy} title={t('Очистить вывод')} onClick={() => update(book.cells.map((c, j) => i === j ? { ...c, outputs: [], execution_count: null } : c))}>⌫</button>}
              <button disabled={busy} title={t('Удалить ячейку')} onClick={() => {
                if (window.confirm(t('Удалить ячейку?'))) { setMarkdownEdit(null); update(book.cells.filter((_, j) => i !== j)) }
              }}>×</button>
            </div>
          </div>
        })}
      </div>
    </>}
  </section>
}
