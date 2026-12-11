import { Fragment, memo, useMemo, useRef } from 'react'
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
  const mirror = useRef<HTMLPreElement>(null)
  const lines = useMemo(() => tokenize(path, value), [path, value])
  return <div className={'code-input' + (lines ? ' highlighted' : '')}>
    {lines && <pre ref={mirror} aria-hidden="true">{lines.map((parts, i) =>
      <Fragment key={i}>{i > 0 && '\n'}{coloredLine(parts, '')}</Fragment>)}{'\u200b'}</pre>}
    <textarea {...props} value={value} onScroll={e => {
      if (!mirror.current) return
      mirror.current.scrollTop = e.currentTarget.scrollTop
      mirror.current.scrollLeft = e.currentTarget.scrollLeft
    }} />
  </div>
}
