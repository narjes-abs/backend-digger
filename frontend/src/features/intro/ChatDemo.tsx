import { useMemo } from 'react'
import type { AnswerData, ResultData } from '../../api/types'
import { AnswerBubble } from '../chat-page/AnswerBubble'
import { GraphCanvas } from '../chat-page/graph/GraphCanvas'
import { buildLeaves } from '../chat-page/graph/leaves'
import '../chat-page/chat-page.css'
import { StageStrip } from './stages'
import { PROGRESS_LINES } from '../chat-page/progress-logic'
import { useStages, useTicker } from './use-stages'

const QUESTION = 'How do I create an order in the PayPal Checkout Orders v2 API?'
const STAGES = ['Ask', 'Search', 'Answer', 'Follow up'] as const
/** The real loading lines, in the order the backend reports them, played inside the Search stage. */
const SEARCH_STEPS = [PROGRESS_LINES.understand, PROGRESS_LINES.rephrase, PROGRESS_LINES.search, PROGRESS_LINES.compare, PROGRESS_LINES.check] as const
const FOLLOW_UPS = ['How do I authorize the payment for an order?', 'Which header makes the request safe to retry?']

const result = (id: string, group: string, method: string, path: string, title: string, score: number, snippet: string, source: string): ResultData => ({
  id, api_key: `${method} ${path}`, group, method, path, title, score, match_reason: 'Matches the question', status: 'active', platforms: ['web'],
  evidence: [{ kind: 'spec', source, location: path, snippet }],
})

/** Example data in the shape of the indexed PayPal spec. */
const RESULTS: ResultData[] = [
  result('r1', 'swagger_postman', 'POST', '/v2/checkout/orders', 'Create order', 0.94, 'Creates an order with an intent and its purchase units.', 'PayPal Checkout Orders v2'),
  result('r2', 'swagger_postman', 'POST', '/v2/checkout/orders/{id}/authorize', 'Authorize payment for order', 0.82, 'Authorizes payment after the buyer approved the order.', 'PayPal Checkout Orders v2'),
  result('r3', 'swagger_postman', 'POST', '/v2/checkout/orders/{id}/capture', 'Capture payment for order', 0.79, 'Captures payment after the buyer approved the order.', 'PayPal Checkout Orders v2'),
]

const ANSWER: AnswerData = {
  kind: 'how_to', headline: 'To create an order, use:', confidence: 'strong', numbered: false,
  items: [
    { label: 'Create order', api_key: 'POST /v2/checkout/orders', detail: 'send the intent and the purchase units', missing: false, result_id: 'r1' },
    { label: 'Authorize or capture', api_key: 'POST /v2/checkout/orders/{id}/authorize', detail: 'after the buyer approves the order', missing: false, result_id: 'r2' },
  ],
  more_count: 0, warnings: [], not_covered: [], choices: [], sources: ['swagger_postman'], feedback: false,
}

/** The real chat page pieces (map, brain, answer bubble) playing a scripted question, one stage at a time. */
export function ChatDemo() {
  const { i, pick } = useStages(STAGES.length)
  const step = useTicker(i === 1, SEARCH_STEPS.length, 850)
  const leaves = useMemo(() => buildLeaves(RESULTS), [])
  const brain = i === 0 ? 'idle' : i === 1 ? 'searching' : 'answered'
  return (
    <div className="dc-card intro-demo" role="group" aria-label="Animated example of the chat page, shown in four stages">
      <div className="intro-demo__screen">
        <div className="intro-demo__map" aria-hidden="true">
          <GraphCanvas leaves={i >= 2 ? leaves : []} brainState={brain} selectedLeafId={null} selectedResultId={null} onSelectLeaf={() => {}} onSelectResult={() => {}} />
        </div>
        <div className="intro-demo__chat">
          <p className="bubble bubble--user">{QUESTION}</p>
          {i === 1 && (
            <div className="progress" role="status">
              {SEARCH_STEPS.slice(0, step + 1).map((line, k, all) => {
                const now = k === all.length - 1
                return (
                  <div key={line} className={now ? 'progress__line progress__line--now' : 'progress__line'}>
                    <span className="progress__icon" aria-hidden="true">{now ? '' : '✓'}</span>
                    {line}
                  </div>
                )
              })}
            </div>
          )}
          {i >= 2 && <div key="a" className="intro-stage-in"><AnswerBubble answer={ANSWER} /></div>}
          {i >= 3 && (
            <ul className="chips intro-stage-in" aria-label="Suggested follow-up questions">
              {FOLLOW_UPS.map((q) => <li key={q}><span className="chip">{q}</span></li>)}
            </ul>
          )}
        </div>
      </div>
      <StageStrip labels={STAGES} i={i} onPick={pick} />
    </div>
  )
}
