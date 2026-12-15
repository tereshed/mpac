import { Fragment, memo, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type { ComponentPropsWithoutRef } from 'react'
import { tokenize } from './syntax.ts'
import type { Piece } from './syntax.ts'
import './syntax.css'

export function coloredLine(parts: Piece[] | undefined, plain: string) {
  return parts?.length ? parts.map(({ kind, text }, i) => kind
    ? <span key={i} className={'syntax-' + kind}>{text}</span> : text) : plain
}

export const CodeText = memo(function CodeText({ path, text }: { path: string; text: string }) {
  const lines = tokenize(path, text)
  return lines ? <>{lines.map((parts, i) =>
    <Fragment key={i}>{i > 0 && '\n'}{coloredLine(parts, '')}</Fragment>)}</> : <>{text}</>
})

export function CodeInput({ path, value, ...props }: ComponentPropsWithoutRef<'textarea'> & { path: string; value: string }) {
  const textarea = useRef<HTMLTextAreaElement>(null)
  const mirror = useRef<HTMLElement>(null)
  const lines = useMemo(() => tokenize(path, value), [path, value])
  const highlighted = lines !== null
  const syncScroll = useCallback(() => {
    const input = textarea.current
    const code = mirror.current
    if (!input || !code) return
    // A pre element and a textarea can have different scroll ranges because
    // of native scrollbars. Move the text by the textarea's exact offset.
    code.style.transform = 'translate(' + -input.scrollLeft + 'px, ' + -input.scrollTop + 'px)'
  }, [])

  useLayoutEffect(syncScroll, [syncScroll, lines, props.rows])
  useLayoutEffect(() => {
    const input = textarea.current
    if (!input || !highlighted) return
    const observer = new ResizeObserver(syncScroll)
    observer.observe(input)
    return () => observer.disconnect()
  }, [highlighted, syncScroll])

  return <div className={'code-input' + (highlighted ? ' highlighted' : '')}>
    {lines && <pre aria-hidden="true"><code ref={mirror}>{lines.map((parts, i) =>
      <Fragment key={i}>{i > 0 && '\n'}{coloredLine(parts, '')}</Fragment>)}{'\u200b'}</code></pre>}
    <textarea {...props} ref={textarea} value={value} onScroll={event => {
      syncScroll()
      props.onScroll?.(event)
    }} />
  </div>
}
