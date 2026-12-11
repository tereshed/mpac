import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize } from '../src/syntax.ts'

test('Python tokens preserve line numbers, tabs, multiline strings and untrusted text', () => {
  const source = 'def привет(x):\n\t# comment\n\treturn """<script>\nexample""" + str(42)\n'
  const lines = tokenize('test.py', source)
  assert.equal(lines.map(parts => parts.map(p => p.text).join('')).join('\n'), source)
  for (const kind of ['keyword', 'comment', 'string', 'number']) assert.ok(lines.flat().some(p => p.kind === kind))
})
test('unrecognized extensions and oversized input remain plain text', () => {
  assert.equal(tokenize('notes.txt', 'x'), null)
  assert.equal(tokenize('test.py', 'x'.repeat(151000)), null)
  assert.ok(tokenize('example.ts', 'const price = 3')[0].some(p => p.kind === 'keyword'))
})
