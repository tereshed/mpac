import { useEffect, useMemo, useState } from 'react'
import { api } from './api'

type FileStatus = 'present' | 'missing' | 'unavailable'
const checkInterval = 3500

export async function readFileStatuses(token: string, paths: readonly string[], signal?: AbortSignal) {
  return api<FileStatus[]>(token, '/native/notebook', { action: 'filestatus', paths }, signal)
}

export function useFileStatuses(token: string, paths: readonly string[]) {
  // Project snapshots and kernel state change frequently. Only restart the
  // checks when the set of paths changes.
  const key = JSON.stringify([...new Set(paths)].sort())
  const files = useMemo(() => JSON.parse(key) as string[], [key])
  const [statuses, setStatuses] = useState<ReadonlyMap<string, FileStatus>>(() => new Map())

  useEffect(() => {
    const abort = new AbortController()
    if (!files.length) {
      setStatuses(previous => previous.size ? new Map() : previous)
      return
    }

    let pending = false
    const refresh = async () => {
      if (pending || document.hidden) return
      pending = true
      try {
        const current = new Map<string, FileStatus>()
        for (let offset = 0; offset < files.length; offset += 64) {
          const batch = files.slice(offset, offset + 64)
          const results = await readFileStatuses(token, batch, abort.signal)
          if (abort.signal.aborted) return
          batch.forEach((path, index) => current.set(path, results[index]))
        }
        setStatuses(previous => {
          if (previous.size === current.size && [...current].every(([path, state]) => previous.get(path) === state)) return previous
          return current
        })
      } catch {
        // Keep the last observations on a transport error. A failed request
        // does not establish that a file was removed.
      } finally {
        pending = false
      }
    }

    void refresh()
    const timer = window.setInterval(refresh, checkInterval)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      abort.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [token, files])

  return statuses
}
