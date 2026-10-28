import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

// The owner's diagram folder, found relative to this config file (no absolute paths in code or URLs).
const DIAGRAM_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '../docs/diagrams/views')
const DIAGRAM_PREFIX = 'diagram-files/'
const VIRTUAL_ID = 'virtual:diagram-files'
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.drawio': 'application/xml; charset=utf-8' }

/** Lists the diagram folder (recursive, only html / png / drawio): name is the path inside the folder. */
function listDiagramFiles() {
  const out: { name: string; kind: string; size: number; modified: string }[] = []
  const walk = (dir: string, rel: string) => {
    if (!existsSync(dir)) return
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const name = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(join(dir, e.name), name)
      else if (MIME[extname(e.name)]) {
        const s = statSync(join(dir, e.name))
        out.push({ name, kind: extname(e.name).slice(1), size: s.size, modified: s.mtime.toISOString() })
      }
    }
  }
  walk(DIAGRAM_DIR, '')
  return out.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
}

/**
 * Diagrams module: serves ../docs/diagrams/views under <base>diagram-files/ and exposes the file list as the
 * virtual module `virtual:diagram-files`. Dev: files are read from disk and the list reloads when the folder
 * changes. Build: the folder is copied into the output under the same prefix.
 */
function diagramFiles(): Plugin {
  return {
    name: 'diagram-files',
    resolveId: (id) => (id === VIRTUAL_ID ? `\0${VIRTUAL_ID}` : undefined),
    load: (id) => (id === `\0${VIRTUAL_ID}` ? `export default ${JSON.stringify(listDiagramFiles())}` : undefined),
    configureServer(server) {
      server.watcher.add(DIAGRAM_DIR)
      const refresh = (file: string) => {
        if (!file.startsWith(DIAGRAM_DIR)) return
        const mod = server.moduleGraph.getModuleById(`\0${VIRTUAL_ID}`)
        if (mod) server.moduleGraph.invalidateModule(mod)
        server.ws.send({ type: 'full-reload' })
      }
      server.watcher.on('add', refresh).on('unlink', refresh).on('change', refresh)
      // Vite strips the base before this runs, so the prefix is relative to it.
      server.middlewares.use(`/${DIAGRAM_PREFIX}`, (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? '').split('?')[0])).replace(/^[/\\]+/, '')
        const file = join(DIAGRAM_DIR, rel)
        if (!file.startsWith(DIAGRAM_DIR + sep) || !MIME[extname(file)] || !existsSync(file)) return next()
        res.setHeader('Content-Type', MIME[extname(file)])
        res.setHeader('Cache-Control', 'no-cache')
        res.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const f of listDiagramFiles()) {
        this.emitFile({ type: 'asset', fileName: DIAGRAM_PREFIX + f.name, source: readFileSync(join(DIAGRAM_DIR, f.name)) })
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), diagramFiles()],
  // the mock scenarios live in ../mocks/conversations
  server: { fs: { allow: ['..'] } },
  // dates show in the viewer's local zone; tests fix the zone so they pass on any machine
  test: { env: { TZ: 'UTC' } },
})
