import { useMemo } from 'react'
import type { AnswerData, ResultData } from '../../api/types'
import { AnswerBubble } from '../chat-page/AnswerBubble'
import { GraphCanvas } from '../chat-page/graph/GraphCanvas'
import { buildLeaves } from '../chat-page/graph/leaves'
import '../chat-page/chat-page.css'
import { StageStrip } from './stages'
import { PROGRESS_LINES } from '../chat-page/progress-logic'
import { useStages, useTicker } from './use-stages'

const QUESTION = 'Which API resets a customer password?'
const STAGES = ['Ask', 'Search', 'Answer', 'Follow up'] as const
/** The real loading lines, in the order the backend reports them, played inside the Search stage. */
const SEARCH_STEPS = [PROGRESS_LINES.understand, PROGRESS_LINES.rephrase, PROGRESS_LINES.search, PROGRESS_LINES.compare, PROGRESS_LINES.check] as const
const FOLLOW_UPS = ['Can an admin force a reset?', 'How long is the link valid?']

const result = (id: string, group: string, method: string, path: string, title: string, score: number, snippet: string, source: string): ResultData => ({
  id, api_key: `${method} ${path}`, group, method, path, title, score, match_reason: 'Matches the question', status: 'active', platforms: ['web'],
  evidence: [{ kind: 'spec', source, location: path, snippet }],
})

/** Invented example data, never real. */
const RESULTS: ResultData[] = [
  result('r1', 'swagger_postman', 'POST', '/auth/password/reset', 'Request a password reset', 0.91, 'Sends a reset link that works for one hour.', 'auth.swagger.json'),
  result('r2', 'git_scrape', 'POST', '/admin/users/{id}/reset', 'Force a reset (admin)', 0.78, 'Admin only. Logged.', 'accounts-service'),
  result('r3', 'docs', 'GET', '/docs/account-recovery', 'Account recovery guide', 0.7, 'Steps for support staff.', 'handbook'),
]

const ANSWER: AnswerData = {
  kind: 'how_to', headline: 'To reset a customer password, use:', confidence: 'strong', numbered: false,
  items: [
    { label: 'Request a reset', api_key: 'POST /auth/password/reset', detail: 'emails a link valid for one hour', missing: false, result_id: 'r1' },
    { label: 'Force a reset (admin)', api_key: 'POST /admin/users/{id}/reset', detail: 'for support staff, logged', missing: false, result_id: 'r2' },
  ],
  more_count: 0, warnings: [], not_covered: [], choices: [], sources: ['swagger_postman', 'git_scrape', 'docs'], feedback: false,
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
