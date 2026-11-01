/** The numbered stage names under a demo; each is a button that jumps to that stage. */
export function StageStrip({ labels, i, onPick }: { labels: readonly string[]; i: number; onPick(n: number): void }) {
  return (
    <ol className="intro-stages" aria-label="Stages">
      {labels.map((l, n) => (
        <li key={l}>
          <button type="button" className={`intro-stages__btn${n === i ? ' is-on' : ''}${n < i ? ' is-done' : ''}`} aria-current={n === i ? 'step' : undefined} onClick={() => onPick(n)}>
            <span className="intro-stages__n">{n + 1}</span>{l}
          </button>
        </li>
      ))}
    </ol>
  )
}
