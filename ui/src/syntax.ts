import Prism from 'prismjs'
import 'prismjs/components/prism-python.js'
import 'prismjs/components/prism-typescript.js'
import 'prismjs/components/prism-json.js'
import 'prismjs/components/prism-rust.js'
import 'prismjs/components/prism-bash.js'
import 'prismjs/components/prism-sql.js'
import 'prismjs/components/prism-yaml.js'
import 'prismjs/components/prism-go.js'

Prism.manual = true
const extensions: Record<string, string> = {
  py: 'python', pyw: 'python', pyi: 'python', js: 'javascript', jsx: 'javascript',
  mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'typescript',
  json: 'json', ipynb: 'json', rs: 'rust', go: 'go', sh: 'bash', bash: 'bash',
  zsh: 'bash', sql: 'sql', yaml: 'yaml', yml: 'yaml', html: 'markup', xml: 'markup',
  svg: 'markup', css: 'css',
}
export type Piece = { kind: string; text: string }

// Return plain text segments. Never render HTML from a project file or notebook.
export function tokenize(path: string, source: string): Piece[][] | null {
  const ext = path.split('.').pop()?.toLowerCase() || ''
  if (!Object.hasOwn(extensions, ext) || source.length > 150_000 || source.split('\n').some(line => line.length > 12000)) return null
  const lines: Piece[][] = [[]]
  function append(token: Prism.TokenStream, kind = '') {
    if (typeof token === 'string') {
      token.split('\n').forEach((text, i) => {
        if (i) lines.push([])
        if (text) lines[lines.length - 1].push({ kind, text })
      })
    } else if (Array.isArray(token)) {
      for (const child of token) append(child, kind)
    } else {
      append(token.content, token.alias === 'string' ? 'string' : token.type)
    }
  }
  try {
    append(Prism.tokenize(source, Prism.languages[extensions[ext]]))
    return lines
  } catch { return null }
}
