import type { Project } from './api'
import type { DocumentFile } from './notebook-jobs.ts'

// The picker returns literal filesystem names. Do not parse a colon, '#' or
// percent escape as a line number or URL when opening a selected file.
export function projectFile(path: string, projects: Project[], preferred?: string): DocumentFile | undefined {
  const match = projects.flatMap(project => project.roots.map(root => ({ project, root,
    prefix: root.path.endsWith('/') ? root.path : root.path + '/' })))
    .filter(({ prefix }) => path.startsWith(prefix) && path.length > prefix.length)
    .sort((a, b) => Number(b.project.id === preferred) - Number(a.project.id === preferred) || b.prefix.length - a.prefix.length)[0]
  if (!match) return
  const relative = path.slice(match.prefix.length)
  if (relative.split('/').some(part => !part || part === '.' || part === '..')) return
  return { project: match.project.id, root: match.root.id, path: relative }
}

export function absoluteFile(file: DocumentFile, projects: Project[]) {
  const folder = file.project ? projects.find(p => p.id === file.project)?.roots.find(r => r.id === file.root)?.path : file.root
  return folder ? folder.replace(/\/$/, '') + '/' + file.path : undefined
}
