import { describe, expect, it } from 'vitest'
import { columnOf, dropPhase, lessonFrom, lessonPrompt, loopStepOf, LOOP_COLUMNS } from './loop'
import { ladderFor } from './gates'

describe('the learning loop', () => {
  it('puts every client stage in exactly one of four columns, in ladder order', () => {
    const flat = LOOP_COLUMNS.flatMap((c) => c.phases)
    expect(flat).toEqual(ladderFor('client'))
  })

  it('reads stages as loop steps', () => {
    expect(loopStepOf('intake')).toBe('plan')
    expect(loopStepOf('design')).toBe('plan')
    expect(loopStepOf('building')).toBe('make')
    expect(loopStepOf('review', 2)).toBe('review')
    expect(loopStepOf('review', 0)).toBe('learn')
    expect(loopStepOf('delivered')).toBe('deliver')
  })

  it('drops forward onto a column’s first stage and back onto its last', () => {
    expect(dropPhase('intake', 'make')).toBe('scheduled')
    expect(dropPhase('building', 'plan')).toBe('design')
    expect(dropPhase('review', 'deliver')).toBe('delivered')
    expect(dropPhase('approval', 'plan')).toBeNull()
    expect(columnOf('approval')).toBe('plan')
  })

  it('takes the lesson from the Review gate note, ignoring blanks', () => {
    expect(lessonFrom({ learned: { checked: true, note: '  Print jigs at 0.28  ' } })).toBe('Print jigs at 0.28')
    expect(lessonFrom({ learned: { checked: true, note: '   ' } })).toBeNull()
    expect(lessonFrom(undefined)).toBeNull()
  })

  it('starts the lesson from the build’s own numbers', () => {
    const p = lessonPrompt({ actualHours: 2.25, machineHours: 10, failedUnits: 0, reprintsEver: 1, actualCost: 40, quotePreTax: 60 })
    expect(p).toContain('2.3 h of your time and 10 h on the machines')
    expect(p).toContain('1 part sent back')
    expect(p).toContain('cost 40.00 against 60.00 quoted')
    const blank = lessonPrompt({ actualHours: 0, machineHours: 0, failedUnits: 0, reprintsEver: 0, actualCost: 0, quotePreTax: null })
    expect(blank.startsWith('What would you change')).toBe(true)
  })
})

describe('the lesson on the Review gate', () => {
  it('is the last client Review item, needs a note, and prompts from the build', async () => {
    const { gatesFor } = await import('./gates')
    const items = gatesFor('review', 'client')
    const last = items[items.length - 1]
    expect(last.key).toBe('learned')
    expect(last.needsNote).toBe(true)
  })

  it('is offered on in-house Made but never blocks Done', async () => {
    const { gatesFor, gateStatus } = await import('./gates')
    const lesson = gatesFor('review', 'inhouse').find((i) => i.key === 'learned')
    expect(lesson?.optional).toBe(true)
    const facts = { kind: 'inhouse', unitsMade: 3 } as never
    const g = gateStatus('review', {}, facts)
    expect(g.blocked).toBe(false)
    expect(g.total).toBe(1)
  })
})

describe('the loop for in-house work', () => {
  it('reads Working, Made and Done as the five steps', () => {
    expect(loopStepOf('design', 0, 'inhouse', false)).toBe('plan')
    expect(loopStepOf('design', 0, 'inhouse', true)).toBe('make')
    expect(loopStepOf('review', 1, 'inhouse')).toBe('review')
    expect(loopStepOf('review', 0, 'inhouse')).toBe('learn')
    expect(loopStepOf('delivered', 0, 'inhouse')).toBe('deliver')
  })
})
