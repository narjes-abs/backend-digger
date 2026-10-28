/** Starter questions per console module. */
import type { ModuleId } from '../../../api/dev-types'

const GENERIC = ['What can I do on this page?', 'What looks wrong or worth checking here?', 'Where is this explained in the docs?']

const SUGGESTIONS: Record<ModuleId, string[]> = {
  overview: ['What needs my attention today?', 'Which questions are not answered well?', 'What do these key numbers mean?'],
  ingest: ['Why did some files fail to ingest?', 'What do clusters on the map mean?', 'Why are some chunks near duplicates?'],
  pipeline: ['What does the active profile change compared with default?', 'Which setting affects retrieval quality most?', 'What happens to my unsaved changes?'],
  testlab: ['Why did the last question get a weak answer?', 'What does the trace summary tell me?', 'How do search modes differ?'],
  evaluation: ['Which run is better and by how much?', 'What do these metrics mean?', 'How do I start a new evaluation run?'],
  logs: ['What are the most frequent errors here?', 'Which area has the highest error share?', 'Where is the raw log file written?'],
  diagrams: ['What does this diagram show?', 'How are the diagrams rebuilt?', 'Which docs changes are still pending in the diagrams?'],
}

/** Three questions: the model's follow-ups for the current page when there are any, otherwise static per module. */
export function suggestionsFor(module: string, followUps: string[] = []): string[] {
  const fu = followUps.filter(Boolean).slice(0, 3)
  if (fu.length) return fu
  return SUGGESTIONS[module as ModuleId] ?? GENERIC
}
