import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import Modal from './Modal'
import { api, errorMessage } from './api'
import { t } from './i18n.ts'
import { readPreference, savePreference } from './session-management'
import './kernel-picker.css'

type Environment = { kind: 'venv' | 'conda'; prefix: string; python: string }
type Inventory = { system: string | null; conda: string | null; root: string; items: Environment[] }
type File = { project: string; root: string; path: string }
type Mode = 'select' | 'attach' | 'venv' | 'conda'
type Props = {
  token: string; file: File; disabled: boolean; active: boolean
  prefix: string; onChange: (prefix: string) => void; missing: boolean
}

function savedPaths(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(readPreference(key, '[]'))
    return Array.isArray(saved) ? saved.filter(p => typeof p === 'string').slice(0, 64) : []
  } catch { return [] }
}

export function kernelPreference(file: File) {
  return 'mpac-kernel:' + JSON.stringify([file.project, file.root, file.path])
}

export default function KernelPicker({ token, file, disabled, active, prefix, onChange, missing }: Props) {
  const [mode, setMode] = useState<Mode | null>(null)
  const [inventory, setInventory] = useState<Inventory>()
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const savedKey = 'mpac-environments:' + file.root
  const open = mode !== null
  const label = prefix ? prefix.split('/').pop() : 'Python 3'
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setInventory(undefined); setError('')
    api<Inventory>(token, '/native/notebook', { action: 'environments', file,
      saved: [prefix, ...savedPaths(savedKey)].filter(Boolean) }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setInventory(data) })
      .catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)) })
    return () => controller.abort()
  }, [open, file, token, prefix, savedKey])

  const select = (value: string) => {
    if (value) savePreference(savedKey, JSON.stringify([value, ...savedPaths(savedKey).filter(p => p !== value)].slice(0, 64)))
    savePreference(kernelPreference(file), value)
    onChange(value)
    setMode(null)
  }
  const submit = async (action: 'attach' | 'create' | 'install') => {
    if (working || disabled) return
    setWorking(true); setError('')
    try {
      const item = await api<Environment>(token, '/native/notebook', { action, file,
        ...(action === 'create' ? { kind: mode, name: name.trim() } : { prefix: action === 'install' ? prefix : path.trim() }) })
      select(item.prefix)
    } catch (e) { setError(errorMessage(e)) }
    finally { setWorking(false) }
  }
  const change = (next: Mode) => { setError(''); setMode(next); setPath(''); setName('') }
  const create = mode === 'venv' || mode === 'conda'
  const supported = mode === 'conda' ? inventory?.conda : inventory?.system
  const directory = (mode === 'conda' ? '.conda' : '.venv') + (name.trim() ? '-' + name.trim() : '')
  return <>
    <button type="button" className="button secondary compact kernel-button" title={prefix || t('Выбрать ядро')}
      disabled={disabled} onClick={() => change('select')} aria-haspopup="dialog">
      <i className={active ? 'connected' : ''} />{t('Ядро')}<strong>{label}</strong>⌄
    </button>
    {open && createPortal(<Modal title={t('Ядро Python')} subtitle={active
      ? t('Смена ядра сбросит переменные. Код и вывод сохранятся.')
      : t('Выберите доверенное окружение. Python запустится при выполнении ячейки.')}
      busy={working} onClose={() => setMode(null)}>
      <div className="kernel-picker">
        <div className="kernel-modes">
          {([['select', t('Выбрать')], ['attach', t('Добавить')], ['venv', '+ Python venv'], ['conda', '+ Conda']] as const).map(([id, title]) =>
            <button type="button" key={id} disabled={working} aria-pressed={mode === id} onClick={() => change(id)}>{title}</button>)}
        </div>
        {!inventory && !error && <p role="status">{t('Ищем окружения…')}</p>}
        {inventory && mode === 'select' && <>
          <div className="kernel-list">
            {[{ prefix: '', python: inventory.system, kind: 'system' }, ...inventory.items].map(item =>
              <button type="button" key={item.prefix} disabled={!item.python || working || disabled} aria-pressed={item.prefix === prefix}
                onClick={() => item.prefix === prefix ? setMode(null) : select(item.prefix)}>
                <span>{item.prefix ? item.prefix.split('/').pop() : 'Python 3'}<small>{item.kind === 'system' ? t('Системный') : item.kind === 'conda' ? 'Conda' : 'venv'}</small></span>
                <code>{item.python || t('Не удалось запустить Python 3')}</code>
              </button>)}
          </div>
          {prefix && !inventory.items.some(item => item.prefix === prefix) && <p role="alert">{t('Окружение не найдено')} · {prefix}</p>}
          {missing && prefix && <button className="button primary compact" type="button" disabled={working || disabled}
            onClick={() => void submit('install')}>{t('Установить пакеты ядра')}</button>}
        </>}
        {inventory && mode === 'attach' && <form onSubmit={e => { e.preventDefault(); void submit('attach') }}>
          <label>{t('Путь к папке venv, Conda или интерпретатору')}
            <input autoFocus required value={path} disabled={working} placeholder="~/miniforge3/envs/analysis" spellCheck={false} onChange={e => setPath(e.target.value)} />
          </label>
          <button type="submit" className="button primary" disabled={!path.trim() || working || disabled}>{t('Добавить и выбрать')}</button>
        </form>}
        {inventory && create && (supported ? <form onSubmit={e => { e.preventDefault(); void submit('create') }}>
          <label>{t('Имя окружения (необязательно)')}
            <input autoFocus value={name} disabled={working} placeholder="analysis" maxLength={48} spellCheck={false} onChange={e => setName(e.target.value)} />
          </label>
          <code>{inventory.root}/{directory}</code>
          <p>{t('Будут установлены ipykernel и jupyter_client. Нужен доступ к сети.')}</p>
          <button type="submit" className="button primary" disabled={working || disabled || !/^[a-zA-Z0-9_-]*$/.test(name)}>{t('Создать и выбрать')}</button>
        </form> : <p>{mode === 'conda' ? t('Conda не найдена. Установите Miniforge, Miniconda или Anaconda. Готовое окружение можно добавить по пути.') : t('Не удалось запустить Python 3')}</p>)}
        {working && <p role="status">{t('Подготовка окружения… Это может занять несколько минут.')}</p>}
        {error && <div role="alert" className="inline-error">{t(error)}</div>}
      </div>
    </Modal>, document.body)}
  </>
}
