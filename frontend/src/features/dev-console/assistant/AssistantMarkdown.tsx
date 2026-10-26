import type { MouseEvent } from 'react'
import { parseMarkdown } from './assistant-logic'
import type { Inline } from './assistant-logic'

function Inlines({ items, onNavigate, onTarget }: { items: Inline[]; onNavigate: (href: string) => void; onTarget: (id: string) => void }) {
  return (
    <>
      {items.map((it, i) => {
        if (it.kind === 'text') return it.text
        if (it.kind === 'bold') return <strong key={i}>{it.text}</strong>
        if (it.kind === 'code') return <code key={i} className="da-code">{it.text}</code>
        if (it.kind === 'target') {
          return <button key={i} type="button" className="da-target" title="Show me where this is on the page" onClick={() => onTarget(it.id)}>{it.label}</button>
        }
        if (it.internal) {
          const go = (e: MouseEvent) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
            e.preventDefault()
            onNavigate(it.href)
          }
          return <a key={i} href={it.href} className="dc-link da-link" onClick={go}>{it.label}</a>
        }
        return <a key={i} href={it.href} className="dc-link da-link" target="_blank" rel="noopener noreferrer">{it.label}</a>
      })}
    </>
  )
}

/** Simple markdown for assistant answers. Links to /dev/... navigate in the app; everything is rendered as text nodes (no raw HTML). */
export function Markdown({ text, onNavigate, onTarget }: { text: string; onNavigate: (href: string) => void; onTarget: (id: string) => void }) {
  const blocks = parseMarkdown(text)
  return (
    <div className="da-md">
      {blocks.map((b, i) => {
        if (b.kind === 'code') return <pre key={i} className="da-pre"><code>{b.text}</code></pre>
        if (b.kind === 'list') {
          const items = b.items.map((it, j) => <li key={j}><Inlines items={it} onNavigate={onNavigate} onTarget={onTarget} /></li>)
          return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
        }
        const first = b.inline[0]
        const see = first?.kind === 'text' && /^See:\s*/.test(first.text)
        const inline = see && first?.kind === 'text' ? [{ ...first, text: first.text.replace(/^See:\s*/, '') }, ...b.inline.slice(1)] : b.inline
        return <p key={i} className={see ? 'da-see' : undefined}>{see && <span className="da-see__label">See</span>}<Inlines items={inline} onNavigate={onNavigate} onTarget={onTarget} /></p>
      })}
    </div>
  )
}
