import { createContext, useContext, useSyncExternalStore } from 'react'
import type { NotebookJobs } from './notebook-jobs.ts'

export const NotebookContext = createContext<NotebookJobs | null>(null)

export function useNotebookJobs() {
  const jobs = useContext(NotebookContext)
  if (!jobs) throw new Error('Missing notebook workspace')
  const entries = useSyncExternalStore(jobs.subscribe, jobs.list)
  return { jobs, entries }
}
