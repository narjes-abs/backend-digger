import { MetricRow, MetricTile, MultiLineChart, Radar, StackedBar, WinnerTile, seriesStyle } from '../../design-system'
import { StageStrip } from './stages'
import { useStages } from './use-stages'

const STAGES = ['Top scorer', 'Balanced', 'Control'] as const

/** Invented example scores (0-1), six metrics so the radar is a hexagon. */
const METRICS = [
  { key: 'hit', label: 'Hit rate', best: 'run 3' },
  { key: 'mrr', label: 'MRR', best: 'run 2' },
  { key: 'recall', label: 'Recall', best: 'run 3' },
  { key: 'faith', label: 'Faithful', best: 'run 3' },
  { key: 'rel', label: 'Relevance', best: 'run 3' },
  { key: 'tools', label: 'Tool match', best: 'run 3' },
] as const
const RUNS = [
  { id: 'run 1', style: seriesStyle(1), values: [0.78, 0.7, 0.74, 0.81, 0.77, 0.72] },
  { id: 'run 2', style: seriesStyle(0), values: [0.84, 0.85, 0.84, 0.86, 0.85, 0.88] },
  { id: 'run 3', style: seriesStyle(2), values: [0.91, 0.83, 0.88, 0.9, 0.89, 0.92] },
]
const BEST = Object.fromEntries(METRICS.map((m) => [m.key, m.best]))

/** The console's real charts (lines per metric, hexagon radar, usage bars) shown one stage at a time. Example data only. */
export function DevDemo() {
  const { i, pick } = useStages(STAGES.length, 5200)
  return (
    <div className="dc-card intro-demo" role="group" aria-label="Animated example of the developer console: compare runs, the winner, usage and cost">
      <div className="intro-layers">
        <div className={`intro-layer${i === 0 ? ' is-on' : ''}`} aria-hidden={i !== 0}>
            <h3 className="intro-demo__title">Find the top scorer</h3>
            <p className="dc-muted">Compare different profile setups on the same questions and find the best setup for your system. The one that leads on the most metrics is the top scorer.</p>
            <div className="intro-annot">
              <MultiLineChart title="Score per metric, by run" height={358} winner="run 3" best={BEST}
                groups={METRICS.map((m) => ({ key: m.key, label: m.label, min: 0.6 }))} series={RUNS} />
              <span className="intro-annot__note"><b>Best model</b> gpt-5-mini · chat</span>
            </div>
            <WinnerTile trophy title={<><span className="intro-win__kind">Top scorer:</span> <span className="intro-win__name" style={RUNS[2].style}>gpt-5-mini · chat</span></>} meta="Leads on 5 of 6 metrics" />
        </div>
        <div className={`intro-layer${i === 1 ? ' is-on' : ''}`} aria-hidden={i !== 1}>
            <h3 className="intro-demo__title">Or the most balanced one</h3>
            <p className="dc-muted">The shapes show what each setup is lacking. A top scorer can have a weak spot. The balanced pick has none, and its outline is the thick one.</p>
            <Radar title="Runs on six metrics" winner="run 2" axes={METRICS.map((m) => ({ key: m.key, label: m.label, min: 0.6, best: m.best }))}
              series={RUNS.map((r) => ({ id: r.id, label: r.id, style: r.style, values: r.values }))} />
            <WinnerTile trophy title={<><span className="intro-win__kind">Balanced:</span> <span className="intro-win__name" style={RUNS[1].style}>gemini-2.5-flash · chat</span></>} meta="Weakest metric still 84%" />
        </div>
        <div className={`intro-layer${i === 2 ? ' is-on' : ''}`} aria-hidden={i !== 2}>
            <h3 className="intro-demo__title">Control over every bit</h3>
            <p className="dc-muted">Analytics, logs, comparisons and system health in one place, down to the cost of each job.</p>
            <MetricRow>
              <MetricTile label="System health" value="All OK" tone="ok" hint="No errors in the logs" />
              <MetricTile label="Calls logged" value="1,240" hint="9% on the backup model" />
              <MetricTile label="Spend today" value="$12.40" hint="$0.01 per question" />
            </MetricRow>
            <StackedBar title="Spend by job" height={300} labels={['Answer', 'Rewrite', 'Scan', 'Judge']} valueFormat={(n) => `$${n.toFixed(2)}`}
              series={[{ id: 'main', label: 'Main model', values: [5.1, 1.6, 0.9, 2.4], tone: 1 }, { id: 'backup', label: 'Backup model', values: [0.9, 0.2, 0.1, 0.2], tone: 4 }]} />
        </div>
      </div>
      <StageStrip labels={STAGES} i={i} onPick={pick} />
    </div>
  )
}
