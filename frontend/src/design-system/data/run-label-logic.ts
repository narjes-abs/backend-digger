/** The run a log line or log-derived row belongs to (the backend adds these fields to every line of a run). */
export interface RunFields { run_id?: string; run_name?: string; source?: string; /** pipeline step that wrote the line, e.g. Embedding */ phase?: string }

/** Older lines carry no run name: the area says where they ran (ingest and eval are started from the console). */
const OLD_RUNS: Record<string, string> = { ingest: 'Ingest', eval: 'New Run' }

/** "dev | New Run" / "usr | Search": who started the run, then what it was, then (when known) the step: "dev | Ingest | Embedding". Without a name the id is shown. */
export function runTitle(f: RunFields, areas: string[] = []): string {
  const guess = f.run_name ? undefined : areas.map((a) => OLD_RUNS[a]).find(Boolean)
  const what = f.run_name || guess || f.run_id || ''
  const who = f.source === 'user' ? 'usr' : f.source === 'console' || guess ? 'dev' : ''
  const head = who && what ? `${who} | ${what}` : what
  return head && f.phase ? `${head} | ${f.phase}` : head
}

/** True when the row knows its run (an id, or an old line whose area implies the run). */
export function hasRun(f: RunFields, areas: string[] = []): boolean {
  return !!runTitle(f, areas)
}
