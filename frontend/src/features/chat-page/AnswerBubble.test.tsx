import type { ReactElement, ReactNode } from 'react'
import { isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AnswerBubble, MessageBubble, ProgressLines } from './AnswerBubble'
import { submitRating } from './feedback'
import type { AnswerData } from '../../api/types'

const answer = (over: Partial<AnswerData> = {}): AnswerData => ({
  kind: 'search',
  headline: 'Checkout uses two APIs.',
  confidence: 'strong',
  numbered: false,
  items: [],
  more_count: 0,
  warnings: [],
  not_covered: [],
  choices: [],
  sources: [],
  feedback: false,
  ...over,
})

const noop = () => {}
const html = (a: AnswerData, extra: Partial<Parameters<typeof AnswerBubble>[0]> = {}) =>
  renderToStaticMarkup(<AnswerBubble answer={a} onSelectResult={noop} onChoose={noop} onRate={noop} {...extra} />)

/** Expands components (they have no hooks) and returns every element that has an onClick, in order. */
function clickables(node: ReactNode, out: ReactElement<Record<string, unknown>>[] = []) {
  if (Array.isArray(node)) node.forEach((n) => clickables(n, out))
  else if (isValidElement<Record<string, unknown>>(node)) {
    if (typeof node.type === 'function') return clickables((node.type as (p: unknown) => ReactNode)(node.props), out)
    if (typeof node.props.onClick === 'function') out.push(node)
    clickables(node.props.children as ReactNode, out)
  }
  return out
}
const textOf = (el: ReactElement<Record<string, unknown>>) => renderToStaticMarkup(el)

const items = [
  { label: 'Checkout', api_key: 'POST /v2/checkout', detail: 'pays for the cart', missing: false, result_id: 'r1', status: 'active' as const },
  { label: 'Old', api_key: 'POST /v1/pay', detail: 'legacy', missing: false, status: 'deprecated' as const, replaced_by: 'POST /v2/payments' },
  { label: 'Redeem', api_key: 'POST /v2/gift/redeem', detail: 'not built', missing: true },
]

describe('AnswerBubble', () => {
  it('shows the headline and no list when there are no items', () => {
    const out = html(answer())
    expect(out).toContain('Checkout uses two APIs.')
    expect(out).not.toContain('<ul')
    expect(out).not.toContain('Closest matches')
  })

  it('uses a numbered list for how_to answers and bullets otherwise', () => {
    expect(html(answer({ numbered: true, items }))).toContain('<ol')
    const bullets = html(answer({ items }))
    expect(bullets).toContain('<ul')
    expect(bullets).not.toContain('<ol')
  })

  it('renders the deprecated tag, the missing item, replaced_by and the api in monospace', () => {
    const out = html(answer({ items }))
    expect(out).toContain('deprecated</span>')
    expect(out).toContain('<i class="ans__missing">missing</i>')
    expect(out).not.toContain('POST /v2/gift/redeem')
    expect(out).toContain('use <code class="ans__api">POST /v2/payments</code>')
    expect(out).toContain('<code class="ans__api">POST /v2/checkout</code>')
  })

  it('renders more_count, warnings, not covered, source labels and the weak tag', () => {
    const out = html(
      answer({
        confidence: 'weak',
        more_count: 3,
        warnings: ['A is deprecated.', 'B differs.'],
        not_covered: ['x', 'y'],
        sources: ['swagger_postman', 'docs'],
      }),
    )
    expect(out).toContain('Closest matches')
    expect(out).toContain('+3 more on the map')
    expect(out).toContain('\u26A0 A is deprecated.')
    expect(out).toContain('\u26A0 B differs.')
    expect(out).toContain('Not covered: x; y')
    expect(out).toContain('Found in: Swagger / Postman · Docs')
  })

  it('renders choices as chips only for clarify and sends the clicked one', () => {
    const onChoose = vi.fn()
    const clarify = answer({ kind: 'clarify', choices: ['Refunds', 'Payments'] })
    expect(html(clarify)).toContain('class="chip"')
    expect(html(answer({ choices: ['Refunds'] }))).not.toContain('class="chip"')
    const chips = clickables(AnswerBubble({ answer: clarify, onSelectResult: noop, onChoose, onRate: noop }))
    ;(chips[1].props.onClick as () => void)()
    expect(onChoose).toHaveBeenCalledWith('Payments')
  })

  it('renders no empty api code when an item has no api_key', () => {
    const out = html(answer({ items: [{ label: 'Login flow', detail: 'no single API', missing: false }] }))
    expect(out).toContain('<b>Login flow</b>')
    expect(out).not.toContain('<code class="ans__api"></code>')
    expect(out).not.toContain('ans__api')
  })

  it('joins not-covered lines without doubled periods', () => {
    const out = html(answer({ not_covered: ['Refunds.', 'Gift cards', 'More...'] }))
    expect(out).toContain('Not covered: Refunds; Gift cards; More...')
  })

  it('gives identical warnings and choices distinct keys', () => {
    const a = answer({ kind: 'clarify', warnings: ['Same.', 'Same.'], choices: ['A', 'A'] })
    expect(html(a).match(/Same\./g)).toHaveLength(2)
    const keys: (string | null)[] = []
    const walk = (node: ReactNode) => {
      if (Array.isArray(node)) node.forEach(walk)
      else if (isValidElement<Record<string, unknown>>(node)) {
        if (node.props.className === 'ans__warn' || (node.type === 'li' && node.key?.endsWith('-A'))) keys.push(node.key)
        walk(node.props.children as ReactNode)
      }
    }
    walk(AnswerBubble({ answer: a, onSelectResult: noop, onChoose: noop, onRate: noop }))
    expect(keys).toHaveLength(4)
    expect(new Set(keys).size).toBe(4)
  })

  it('makes only items with a result id clickable and passes that id', () => {
    const onSelectResult = vi.fn()
    const found = clickables(AnswerBubble({ answer: answer({ items }), onSelectResult, onChoose: noop, onRate: noop }))
    expect(found).toHaveLength(1)
    expect(textOf(found[0])).toContain('POST /v2/checkout')
    ;(found[0].props.onClick as () => void)()
    expect(onSelectResult).toHaveBeenCalledWith('r1')
  })

  it('shows the thumbs only with feedback on and a known message id', () => {
    expect(html(answer({ feedback: true }))).not.toContain('Helpful')
    expect(html(answer({ feedback: false }), { messageId: 'm1' })).not.toContain('Helpful')
    const out = html(answer({ feedback: true }), { messageId: 'm1' })
    expect(out).toContain('aria-label="Helpful"')
    expect(out).toContain('aria-label="Not helpful"')
  })

  it('marks the chosen thumb pressed and disables both once rated', () => {
    const out = html(answer({ feedback: true }), { messageId: 'm1', rating: 'down' })
    expect(out.match(/disabled=""/g)).toHaveLength(2)
    expect(out).toMatch(/aria-label="Not helpful" aria-pressed="true"/)
    expect(out).toMatch(/aria-label="Helpful" aria-pressed="false"/)
  })

  it('calls onRate with the clicked rating', () => {
    const onRate = vi.fn()
    const thumbs = clickables(AnswerBubble({ answer: answer({ feedback: true }), messageId: 'm1', onSelectResult: noop, onChoose: noop, onRate }))
    ;(thumbs[0].props.onClick as () => void)()
    expect(onRate).toHaveBeenCalledWith('up')
  })
})

describe('MessageBubble', () => {
  const handlers = { onSelectResult: noop, onChoose: noop, onRate: noop }
  it('keeps the plain-text rendering for a message without an answer', () => {
    const out = renderToStaticMarkup(<MessageBubble message={{ role: 'assistant', text: 'Plain streamed text' }} loading={false} {...handlers} />)
    expect(out).toContain('Plain streamed text')
    expect(out).not.toContain('ans')
  })
  it('ignores the streamed text when there is a structured answer', () => {
    const message = { role: 'assistant' as const, text: 'Plain streamed text', answer: answer() }
    const out = renderToStaticMarkup(<MessageBubble message={message} loading={false} {...handlers} />)
    expect(out).toContain('Checkout uses two APIs.')
    expect(out).not.toContain('Plain streamed text')
  })
  it('shows the error bubble even when an answer arrived first', () => {
    const message = { role: 'assistant' as const, text: 'Request failed', error: true, answer: answer() }
    const out = renderToStaticMarkup(<MessageBubble message={message} loading={false} {...handlers} />)
    expect(out).toContain('bubble--error')
    expect(out).toContain('Request failed')
  })
})

describe('submitRating', () => {
  it('posts once with the right body and refuses a second rating', () => {
    const sendFeedback = vi.fn().mockResolvedValue({ ok: true })
    const message: { messageId?: string; rating?: 'up' | 'down' } = { messageId: 'm7' }
    expect(submitRating({ sendFeedback }, 's1', message, 'up')).toBe(true)
    expect(sendFeedback).toHaveBeenCalledWith({ session_id: 's1', message_id: 'm7', rating: 'up' })
    message.rating = 'up'
    expect(submitRating({ sendFeedback }, 's1', message, 'down')).toBe(false)
    expect(sendFeedback).toHaveBeenCalledTimes(1)
  })

  it('sends nothing without a message id, and only warns when the request fails', async () => {
    const sendFeedback = vi.fn().mockRejectedValue(new Error('offline'))
    expect(submitRating({ sendFeedback }, 's1', {}, 'up')).toBe(false)
    expect(sendFeedback).not.toHaveBeenCalled()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(submitRating({ sendFeedback }, 's1', { messageId: 'm1' }, 'down')).toBe(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('read-only use (no handlers, as in the Playground trace)', () => {
  it('shows items with a result id as plain text and choices as plain chips, with no thumbs', () => {
    const out = renderToStaticMarkup(<AnswerBubble answer={answer({ kind: 'clarify', items, choices: ['Orders', 'Payments'], feedback: true })} messageId="m1" />)
    expect(out).not.toContain('<button')
    expect(out).toContain('<span class="chip">Orders</span>')
    expect(out).toContain('Checkout')
  })
})

describe('ProgressLines', () => {
  it('is a polite live region showing every line, the current one last', () => {
    const out = renderToStaticMarkup(<ProgressLines lines={['Sending your question', 'Searching the docs']} />)
    expect(out).toContain('role="status"')
    expect(out).toContain('aria-live="polite"')
    expect(out.indexOf('Sending your question')).toBeLessThan(out.indexOf('Searching the docs'))
    expect(out.match(/progress__line--now/g)).toHaveLength(1)
  })
})
