import { Link } from 'react-router-dom'
import type { BriefingLine } from '../../../api/dev-types'
import { linkTarget } from '../registry'
import { RawLogLink } from './RawLogLink'

/** A briefing: short lines, each optionally linking to the module that fixes it and to its raw log. */
export function Briefing({ lines }: { lines: BriefingLine[] }) {
  return (
    <ul className="dc-briefing">
      {lines.map((l, i) => (
        <li key={i}>
          <span>{l.text}</span>
          {l.module && <Link to={linkTarget(l.module, { text: l.text }).to} className="dc-link">Open {linkTarget(l.module, { text: l.text }).label}</Link>}
          {l.log && <RawLogLink log={l.log} />}
        </li>
      ))}
    </ul>
  )
}
