import { createPortal } from 'react-dom'
import Modal from './Modal'
import { t } from './i18n.ts'
import type { Cell } from './notebook.ts'
import type { CellAction } from './notebook-commands.ts'

const icons = {
  cut: 'M8 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 9l13 11M8 16 21 4',
  copy: 'M9 9h12v12H9zM15 6V3H3v12h3',
  paste: 'M9 5H5v16h14V5h-4M9 3h6v4H9zM9 12h6M9 16h4',
  up: 'M12 20V4m-7 7 7-7 7 7',
  down: 'M12 4v16m-7-7 7 7 7-7',
  restore: 'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3',
  delete: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
}

export function NotebookTools({ cell, first, last, busy, canPaste, canRestore, apply }: {
  cell?: Cell; first: boolean; last: boolean; busy: boolean; canPaste: boolean; canRestore: boolean
  apply: (action: CellAction) => void
}) {
  const button = (action: keyof typeof icons, label: string, key: string, disabled = !cell) =>
    <button type="button" disabled={busy || disabled} title={label + ' (' + key + ')'} aria-label={label}
      onClick={() => apply(action)}>
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[action]} /></svg>
    </button>
  return <>
    <select aria-label={t('Тип ячейки')} disabled={!cell || busy} value={cell?.cell_type ?? 'code'}
      onChange={e => apply(e.target.value as Cell['cell_type'])}>
      <option value="code">{t('Код')}</option><option value="markdown">Markdown</option><option value="raw">Raw</option>
    </select>
    <div className="nb-actions">
      {button('up', t('Переместить выше'), '⌥↑', first)}
      {button('down', t('Переместить ниже'), '⌥↓', last)}
    </div>
    <div className="nb-actions">
      {button('cut', t('Вырезать ячейку'), 'X')}
      {button('copy', t('Копировать ячейку'), 'C')}
      {button('paste', t('Вставить ячейку'), 'V', !canPaste)}
      {button('delete', t('Удалить ячейку'), 'D D')}
      {button('restore', t('Вернуть удалённую ячейку'), 'Z', !canRestore)}
    </div>
  </>
}

export function NotebookHelp({ close }: { close: () => void }) {
  const row = (keys: string, label: string) => <div><kbd>{keys}</kbd><span>{label}</span></div>
  return createPortal(<Modal title={t('Горячие клавиши ноутбука')} onClose={close}
    subtitle={t('Нажмите Esc в ячейке для команд, Enter для редактирования.')}>
    <div className="nb-shortcuts">
      {row('Shift + Enter', t('Выполнить и перейти к следующей ячейке'))}
      {row('⌘ / Ctrl + Enter', t('Выполнить без перехода'))}
      {row('⌥ / Alt + Enter', t('Выполнить и вставить ячейку ниже'))}
      {row('⌘+/ · Ctrl+/', t('Закомментировать строку или выделение в Python и обратно'))}
      {row('⌘ / Ctrl + S', t('Сохранить файл'))}
      <h3>{t('Команды ячейки')} · Esc</h3>
      {row('↑ K / ↓ J', t('Предыдущая или следующая ячейка'))}
      {row('⌥↑ / ⌥↓', t('Переместить выше') + ' / ' + t('Переместить ниже'))}
      {row('A / B', t('Добавить ячейку выше или ниже'))}
      {row('Y / M / R', t('Код') + ' / Markdown / Raw')}
      {row('X / C', t('Вырезать ячейку') + ' / ' + t('Копировать ячейку'))}
      {row('V / Shift + V', t('Вставить копию ниже или выше'))}
      {row('D D', t('Удалить ячейку'))}
      {row('Z', t('Вернуть удалённую ячейку'))}
      {row('H', t('Горячие клавиши ноутбука'))}
    </div>
  </Modal>, document.body)
}
