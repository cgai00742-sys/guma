/**
 * What is still missing from the shop's setup, named and linked.
 *
 * The notice used to name the SECTION ("still to do: your shop") and link
 * to the setup guide. The guide counts an email or phone as optional, so it
 * answered "setup is finished" -- and the notice stayed up without ever
 * saying what it wanted (CG, 21 Dec). So: name the exact thing, and make
 * the name a link to the field that takes it.
 *
 * One component for both Dashboard and Projects, so the two cannot drift.
 */
import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import type { Gap, SetupPlan } from '../lib/setupPlan'

/** A brand-new shop can have a dozen; past this the guide is the better way in. */
const SHOWN = 4

/** The gaps as links: "add an email or phone, set a deposit". */
export function GapLinks({ gaps, max = gaps.length }: { gaps: Gap[]; max?: number }) {
  const shown = gaps.slice(0, max)
  const more = gaps.length - shown.length
  return (
    <>
      {shown.map((g, i) => (
        <Fragment key={g.label}>
          {i > 0 && ', '}
          <Link to={g.to}>{g.label}</Link>
        </Fragment>
      ))}
      {more > 0 && (
        <>
          {' '}and <Link to="/setup-guide">{more} more</Link>
        </>
      )}
    </>
  )
}

export default function SetupNotice({ plan }: { plan: SetupPlan }) {
  if (plan.done) return null
  const wrong = plan.distorting.length > 0
  // The reason, for the first thing on the list.
  const why = plan.distorting[0]?.cost ?? plan.remaining.find((s) => s.cost)?.cost
  return (
    <div className={wrong ? 'attn crit' : 'notice'} style={{ margin: 0 }} data-testid="setup-notice">
      <span>
        <b>{wrong ? 'Your numbers are not right yet.' : `${Math.round(plan.completeness * 100)}% configured.`}</b>{' '}
        {why && `${why} `}
        Still to do: <GapLinks gaps={plan.gaps} max={SHOWN} />.
      </span>
    </div>
  )
}
