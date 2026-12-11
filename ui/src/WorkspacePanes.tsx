import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { t } from './i18n.ts'
import { readPreference, savePreference } from './session-management'
import './workspace-panes.css'

const widthKey = 'mpac-terminal-width-percent'
const clamp = (n: number) => Number.isFinite(n) ? Math.min(65, Math.max(35, Math.round(n))) : 50

export function useWideWorkspace() {
  const [media] = useState(() => window.matchMedia('(min-width: 1000px)'))
  const [wide, setWide] = useState(media.matches)
  useEffect(() => {
    const resize = () => setWide(media.matches)
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [media])
  return wide
}

export default function WorkspacePanes({ split, children }: { split: boolean; children: [ReactNode, ReactNode] }) {
  const [width, setWidth] = useState(() => clamp(Number(readPreference(widthKey, '50'))))
  const commit = (next: number) => {
    setWidth(clamp(next))
    savePreference(widthKey, String(clamp(next)))
  }
  const label = t('Изменить ширину терминала')
  return <div className={split ? 'workspace-panes split-view' : 'workspace-panes'}
    style={split ? { gridTemplateColumns: `minmax(0, ${width}fr) 8px minmax(0, ${100 - width}fr)` } : undefined}>
    {children[0]}
    {split && <div role="separator" aria-orientation="vertical" aria-label={label} title={label}
      className="workspace-divider" tabIndex={0} aria-valuemin={35} aria-valuemax={65} aria-valuenow={width}
      onPointerDown={e => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        e.preventDefault()
      }}
      onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const rect = e.currentTarget.parentElement!.getBoundingClientRect()
        setWidth(clamp(100 * (e.clientX - rect.left - 4) / (rect.width - 8)))
      }}
      onLostPointerCapture={() => commit(width)}
      onDoubleClick={() => commit(50)}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return
        e.preventDefault()
        commit(e.key === 'Home' ? 35 : e.key === 'End' ? 65 : width + (e.key === 'ArrowLeft' ? -2 : 2))
      }} />}
    {children[1]}
  </div>
}
