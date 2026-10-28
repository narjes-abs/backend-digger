import { groupInfo } from './graph/leaves'
import type { ReactNode } from 'react'
import type { AnswerData, AnswerItem } from '../../api/types'

export type Rating = 'up' | 'down'

interface AnswerBubbleProps {
  answer: AnswerData
  /** set once the turn is done; the thumbs show only when it is known */
  messageId?: string
  /** the rating already given for this message (it cannot be changed) */
  rating?: Rating
  /** an item with a result id was clicked: select that result like a click on the map; without it the items are plain text (read-only view) */
  onSelectResult?(resultId: string): void
  /** a clarify choice was clicked: send it as the next question; without it the choices are plain chips */
  onChoose?(text: string): void
  onRate?(rating: Rating): void
}

/** One trailing period removed (an ellipsis stays), so joined gaps do not read "a.; b.". */
export function stripPeriod(text: string): string {
  const t = text.trim()
  return t.endsWith('.') && !t.endsWith('..') ? t.slice(0, -1) : t
}

function ItemBody({ item }: { item: AnswerItem }) {
  return (
    <>
      <b>{item.label}</b>{' '}
      {item.missing ? <i className="ans__missing">missing</i> : item.api_key && <code className="ans__api">{item.api_key}</code>}
      {item.status === 'deprecated' && <span className="status status--deprecated ans__dep">deprecated</span>}
      {item.detail && <> {item.detail}</>}
      {item.replaced_by && <> &rarr; use <code className="ans__api">{item.replaced_by}</code></>}
    </>
  )
}

/** The assistant bubble for a structured answer. It has no state of its own: the parent keeps the rating. */
export function AnswerBubble({ answer, messageId, rating, onSelectResult, onChoose, onRate }: AnswerBubbleProps) {
  const List = answer.numbered ? 'ol' : 'ul'
  const sources = answer.sources.map((s) => groupInfo(s).label)
  return (
    <>
      <div className="bubble bubble--assistant ans">
        <p className="ans__head">
          {answer.confidence === 'weak' && <span className="ans__weak">Closest matches</span>}
          {answer.headline}
        </p>
        {answer.items.length > 0 && (
          <List className="ans__list">
            {answer.items.map((item, i) => (
              <li key={`${i}-${item.api_key ?? ''}`}>
                {item.result_id && onSelectResult ? (
                  <button type="button" className="ans__item" onClick={() => onSelectResult(item.result_id as string)}>
                    <ItemBody item={item} />
                  </button>
                ) : (
                  <ItemBody item={item} />
                )}
              </li>
            ))}
          </List>
        )}
        {answer.more_count > 0 && <p className="ans__muted">+{answer.more_count} more on the map</p>}
        {answer.warnings.map((w, i) => (
          <p key={`${i}-${w}`} className="ans__warn">&#9888; {w}</p>
        ))}
        {answer.not_covered.length > 0 && <p className="ans__muted">Not covered: {answer.not_covered.map(stripPeriod).join('; ')}</p>}
        {sources.length > 0 && <p className="ans__src">Found in: {sources.join(' · ')}</p>}
        {answer.kind === 'clarify' && answer.choices.length > 0 && (
          <ul className="chips" aria-label="Choices">
            {answer.choices.map((c, i) => (
              <li key={`${i}-${c}`}>{onChoose ? <button type="button" className="chip" onClick={() => onChoose(c)}>{c}</button> : <span className="chip">{c}</span>}</li>
            ))}
          </ul>
        )}
      </div>
      {answer.feedback && messageId && onRate && (
        <div className="ans__thumbs" role="group" aria-label="Rate this answer">
          <button type="button" className="ans__thumb" aria-label="Helpful" aria-pressed={rating === 'up'} disabled={rating !== undefined} onClick={() => onRate('up')}>
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 11v9H4v-9h3zm2 9V11l4-7c1.5 0 2.5 1.2 2.2 2.6L14.8 10H20a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 18.8 20H9z" fill="currentColor" /></svg>
          </button>
          <button type="button" className="ans__thumb" aria-label="Not helpful" aria-pressed={rating === 'down'} disabled={rating !== undefined} onClick={() => onRate('down')}>
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" style={{ transform: 'scaleY(-1)' }}><path d="M7 11v9H4v-9h3zm2 9V11l4-7c1.5 0 2.5 1.2 2.2 2.6L14.8 10H20a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 18.8 20H9z" fill="currentColor" /></svg>
          </button>
        </div>
      )}
    </>
  )
}

/** Plain progress while an answer loads: the current line, with the lines before it faded. */
export function ProgressLines({ lines }: { lines: string[] }): ReactNode {
  if (lines.length === 0) return <span className="dots" role="status" aria-label="Working">...</span>
  return (
    <span className="progress" role="status" aria-live="polite">
      {lines.map((line, i) => {
        const now = i === lines.length - 1
        return (
          <span key={`${i}-${line}`} className={now ? 'progress__line progress__line--now' : 'progress__line'}>
            <span className="progress__icon" aria-hidden="true">{now ? '' : '✓'}</span>
            {line}
          </span>
        )
      })}
    </span>
  )
}

export interface BubbleMessage {
  role: 'user' | 'assistant'
  text: string
  error?: boolean
  answer?: AnswerData
  messageId?: string
  rating?: Rating
}

/** One chat message: the structured bubble when the turn has an answer, else the plain text (also for errors). */
export function MessageBubble({
  message,
  loading,
  progress = [],
  ...handlers
}: { message: BubbleMessage; loading: boolean; progress?: string[] } & Omit<AnswerBubbleProps, 'answer' | 'messageId' | 'rating'>): ReactNode {
  if (message.answer && !message.error) {
    return <AnswerBubble answer={message.answer} messageId={message.messageId} rating={message.rating} {...handlers} />
  }
  return (
    <p className={`bubble bubble--${message.role}${message.error ? ' bubble--error' : ''}`}>
      {message.text || (loading ? <ProgressLines lines={progress} /> : '')}
    </p>
  )
}
