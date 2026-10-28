// Reports unused CSS classes, unused exports and unreferenced files in src. Run: node scripts/dead-code.mjs
// A class counts as used when its full name appears in source text or when it starts with a literal prefix that source builds with `${...}`.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../src', import.meta.url))
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p] })
const files = walk(SRC)
const code = files.filter((f) => /\.(tsx?|jsx?)$/.test(f))
const css = files.filter((f) => f.endsWith('.css'))
const text = new Map(code.map((f) => [f, readFileSync(f, 'utf8')]))
const all = [...text.values()].join('\n')

const prefixes = new Set()
for (const m of all.matchAll(/([A-Za-z0-9_-]+)\$\{/g)) prefixes.add(m[1])
for (const m of all.matchAll(/['"`]([A-Za-z0-9_-]+(?:--|__|-))['"`]\s*\+/g)) prefixes.add(m[1])

const deadClasses = []
for (const f of css) {
  const names = new Set([...readFileSync(f, 'utf8').matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]))
  for (const n of names) {
    if (/^\d/.test(n) || all.includes(n)) continue
    if ([...prefixes].some((p) => n.startsWith(p))) continue
    deadClasses.push(`${relative(SRC, f)}  .${n}`)
  }
}

const deadExports = []
for (const [f, s] of text) {
  if (/\.test\.|index\.tsx?$/.test(f)) continue
  for (const m of s.matchAll(/^export (?:async )?(?:function|const|class|interface|type|enum) (\w+)/gm)) {
    const n = m[1]
    const used = [...text].some(([g, t]) => g !== f && new RegExp(`\\b${n}\\b`).test(t))
    const usedHere = (s.match(new RegExp(`\\b${n}\\b`, 'g')) ?? []).length > 1
    if (!used && !usedHere) deadExports.push(`${relative(SRC, f)}  ${n}`)
  }
}

const deadFiles = []
for (const f of code) {
  if (/\.test\.|main\.tsx$|vite-env|\.d\.ts$/.test(f)) continue
  const stem = basename(f).replace(/\.(tsx?|jsx?)$/, '')
  const dir = basename(dirname(f))
  const imported = [...text].some(([g, t]) => g !== f && (new RegExp(`(?:from|import\\() ?'[^']*/${stem}(?:\\.tsx?)?'`).test(t) || (stem === 'index' && new RegExp(`from '[^']*/${dir}'`).test(t))))
  if (!imported) deadFiles.push(relative(SRC, f))
}
for (const f of css) {
  const stem = basename(f)
  const cssText = css.map((g) => readFileSync(g, 'utf8')).join('\n')
  if (!all.includes(`/${stem}'`) && !all.includes(`./${stem}'`) && !cssText.includes(`/${stem}'`)) deadFiles.push(relative(SRC, f))
}

const out = (title, list) => { console.log(`\n${title} (${list.length})`); list.sort().forEach((l) => console.log('  ' + l)) }
out('Unused CSS classes', deadClasses)
out('Unused exports', deadExports)
out('Unreferenced files', deadFiles)
process.exit(deadClasses.length + deadExports.length + deadFiles.length ? 1 : 0)
