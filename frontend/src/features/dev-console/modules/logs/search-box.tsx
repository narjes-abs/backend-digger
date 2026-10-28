import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { tryParse } from './query-lang'
import { applySuggestion, chipsOf, removeChip, suggest, type Chip, type SuggestContext, type Suggestion } from './query-ui'

const KIND_LABEL: Record<Suggestion['kind'], string> = { field: 'field', operator: 'operator', value: 'value', keyword: 'keyword', recent: 'recent', example: 'saved' }

const HELP: Array<[string, string, string]> = [
  ['timeout', 'Free text: the word appears in the message. Several terms must all match.', 'timeout retry'],
  ['"exact phrase"', 'The phrase, as written. Use \\" for a quote inside.', '"turn failed"'],
  ['field:value', 'Field equals value (any case). field=value is the same. * is a wildcard.', 'session:eval-*'],
  ['ms>1000', 'Numbers compare with > >= < <=. A row without that field does not match.', 'ms>1000 ms<=50'],
  ['!= / - / NOT', 'Leave matches out. The - goes right before the term.', '-level:debug  NOT tool:search*'],
  ['OR, ( )', 'Either side. AND is the default and binds tighter than OR; parentheses group.', '(level:error OR level:warn) ms>500'],
  ['level:', 'debug, info, warn or error. Comparisons use that order.', 'level>=warn'],
  ['area:', 'The log area (ingest, retrieval, agent, api, guards, eval). Use All areas to search them together.', 'area:api'],
  ['time:', 'Relative -15m -1h -7d, now, today, yesterday, or an ISO date or time (UTC).', 'time>-1h  time:2026-10-25'],
  ['\\', 'Escape the next character, for example a literal star or parenthesis.', 'path:a\\*b'],
]

function Help({ onPick }: { onPick: (q: string) => void }) {
  return (
    <div className="qb-help" role="region" aria-label="Search syntax">
      <table className="dc-table">
        <thead><tr><th scope="col">Write</th><th scope="col">Meaning</th><th scope="col">Try</th></tr></thead>
        <tbody>
          {HELP.map(([syntax, meaning, example]) => (
            <tr key={syntax}>
              <td><code>{syntax}</code></td>
              <td>{meaning}</td>
              <td>{example.split('  ').map((x) => <button key={x} type="button" className="qb-try" onClick={() => onPick(x)}>{x}</button>)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="dc-faint">Keys: ↑ ↓ move in the suggestions, Enter or Tab take one, Esc closes. Click a value in a row to filter by it; Shift-click leaves it out; click it again to undo.</p>
    </div>
  )
}

function ChipView({ chip, onEdit, onRemove }: { chip: Chip; onEdit: () => void; onRemove: () => void }) {
  return (
    <span className={`qb-chip${chip.negated ? ' is-not' : ''}`} data-kind={chip.kind}>
      <button type="button" className="qb-chip__body" title="Click to edit this filter in the text" onClick={onEdit}>
        {chip.negated && <span className="qb-chip__not">NOT</span>}
        {chip.kind === 'field' ? <><strong>{chip.field}</strong><span className="qb-chip__op">{chip.op}</span>{chip.value}</> : chip.value}
      </button>
      <button type="button" className="qb-chip__x" aria-label={`Remove filter ${chip.raw}`} onClick={onRemove}>×</button>
    </span>
  )
}

interface Props {
  value: string
  onChange: (v: string) => void
  /** Enter without a highlighted suggestion: the query is "submitted" (kept in the recent list) */
  onCommit: (v: string) => void
  ctx: SuggestContext
  placeholder?: string
}

/** One search box with live autocomplete, removable chips for the parsed filters and an underlined syntax error. */
export function SearchBox({ value, onChange, onCommit, ctx, placeholder }: Props) {
  const id = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const hlRef = useRef<HTMLDivElement>(null)
  const pendingCaret = useRef<number | null>(null)
  const [caret, setCaret] = useState(value.length)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [helpOpen, setHelpOpen] = useState(false)
  const parsed = useMemo(() => tryParse(value), [value])
  const chips = useMemo(() => chipsOf(value), [value])
  const items = useMemo(() => (open ? suggest(value, Math.min(caret, value.length), ctx) : []), [open, value, caret, ctx])
  const err = parsed.error
  const incomplete = !!err && err.end >= value.length // still being typed: a hint, not an alarm

  useLayoutEffect(() => {
    if (pendingCaret.current !== null && inputRef.current) {
      inputRef.current.setSelectionRange(pendingCaret.current, pendingCaret.current)
      setCaret(pendingCaret.current)
      pendingCaret.current = null
    }
  }, [value])

  const syncScroll = () => { if (hlRef.current && inputRef.current) hlRef.current.scrollLeft = inputRef.current.scrollLeft }
  const change = (v: string, at?: number) => { pendingCaret.current = at ?? null; setActive(-1); onChange(v) }
  const accept = (s: Suggestion) => {
    const r = applySuggestion(value, s)
    change(r.text, r.caret)
    setOpen(s.kind === 'field' || s.kind === 'operator' || s.kind === 'value' || s.kind === 'keyword')
    inputRef.current?.focus()
  }
  const selectRange = (c: Chip) => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    el.setSelectionRange(c.start, c.end)
    setCaret(c.end)
    setOpen(false)
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) { setOpen(true); return }
      if (!items.length) return
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((a) => (a < 0 ? (step > 0 ? 0 : items.length - 1) : (a + step + items.length) % items.length))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (open && active >= 0 && items[active]) accept(items[active])
      else { setOpen(false); onCommit(value) }
    } else if (e.key === 'Tab') {
      if (open && items.length) { e.preventDefault(); accept(items[active >= 0 ? active : 0]) }
    } else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); setOpen(false) } else if (helpOpen) setHelpOpen(false)
    }
  }

  const bad = err ? { from: Math.min(err.pos, value.length), to: Math.max(Math.min(err.end, value.length), Math.min(err.pos + 1, value.length)) } : null
  const optionId = (i: number) => `${id}-opt-${i}`

  return (
    <div className="qb" data-assist-id="logs-search">
      <div className="qb-row">
        <div className={`qb-field${err && !incomplete ? ' is-bad' : ''}`}>
          <div className="qb-hl" ref={hlRef} aria-hidden="true">
            {bad ? <>{value.slice(0, bad.from)}<span className={incomplete ? 'qb-hint-mark' : 'qb-err'}>{value.slice(bad.from, bad.to) || ' '}</span>{value.slice(bad.to)}</> : value}
          </div>
          <input
            ref={inputRef}
            type="text"
            className="qb-input"
            role="combobox"
            aria-label="Search the log"
            aria-expanded={open && items.length > 0}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
            aria-invalid={!!err && !incomplete}
            aria-describedby={err ? `${id}-err` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder={placeholder ?? 'Search: timeout  level:error  ms>1000  session:eval-*'}
            value={value}
            onChange={(e) => { setCaret(e.target.selectionStart ?? e.target.value.length); setOpen(true); change(e.target.value) }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? value.length)}
            onScroll={syncScroll}
            onKeyUp={syncScroll}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onClick={() => setOpen(true)}
            onKeyDown={onKeyDown}
          />
          {value && <button type="button" className="qb-clear" aria-label="Clear the search" onClick={() => { change(''); setOpen(false); inputRef.current?.focus() }}>×</button>}
          {open && items.length > 0 && (
            <ul className="qb-list" id={`${id}-list`} role="listbox" aria-label="Suggestions">
              {items.map((s, i) => (
                <li key={s.id} id={optionId(i)} role="option" aria-selected={i === active} className={i === active ? 'is-active' : undefined}
                  onMouseDown={(e) => { e.preventDefault(); accept(s) }} onMouseEnter={() => setActive(i)}>
                  <span className="qb-list__label">{s.label}</span>
                  {s.detail && <span className="qb-list__detail">{s.detail}</span>}
                  <span className="qb-list__kind">{KIND_LABEL[s.kind]}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button type="button" className="dc-btn dc-btn--sm qb-help-btn" aria-expanded={helpOpen} aria-label="Search syntax help" onClick={() => setHelpOpen((o) => !o)}>? Syntax</button>
      </div>
      {err && <div id={`${id}-err`} className={incomplete ? 'qb-msg' : 'qb-msg is-bad'} role={incomplete ? undefined : 'alert'}>{err.message}</div>}
      {chips.length > 0 && (
        <div className="qb-chips" role="list" aria-label="Active filters">
          {chips.map((c) => (
            <span key={c.id} role="listitem" className="qb-chip-wrap">
              {c.join && <span className="qb-join">OR</span>}
              <ChipView chip={c} onEdit={() => selectRange(c)} onRemove={() => change(removeChip(value, c))} />
            </span>
          ))}
        </div>
      )}
      {helpOpen && <Help onPick={(q) => { change(q, q.length); setHelpOpen(false); inputRef.current?.focus() }} />}
    </div>
  )
}
