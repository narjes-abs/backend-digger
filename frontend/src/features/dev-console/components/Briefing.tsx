import { Link } from 'react-router-dom'
import type { BriefingLine } from '../../../api/dev-types'
import { DEV_MODULES, modulePath } from '../registry'
import { RawLogLink } from './RawLogLink'

/** A briefing: short lines, each optionally linking to the module that fixes it and to its raw log. */
export function Briefing({ lines }: { lines: BriefingLine[] }) {
  return (
    <ul className="dc-briefing">
      {lines.map((l, i) => (
        <li key={i}>
          <span>{l.text}</span>
          {l.module && <Link to={modulePath(l.module)} className="dc-link">Open {DEV_MODULES.find((m) => m.id === l.module)?.label ?? l.module}</Link>}
          {l.log && <RawLogLink log={l.log} />}
        </li>
      ))}
    </ul>
  )
}
