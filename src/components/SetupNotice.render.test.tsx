// @vitest-environment jsdom
/**
 * The setup notice, from the words on it to the box it is about.
 *
 * CG, 21 Dec: "93% configured. Still to do: your shop" on a shop whose
 * owner had filled everything in. The blank was an email or phone, which
 * Settings called optional and the setup guide called finished.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { makeCtx } from '../lib/fixtures'
import { planFor } from '../lib/setupPlan'
import type { ShopContext } from '../lib/data.types'
import SetupNotice from './SetupNotice'
import Settings from '../screens/Settings'
import Wizard from '../screens/Wizard'

vi.mock('../lib/data', async () => ({
  ...(await import('../lib/data.types')),
  listJobs: vi.fn(async () => []),
  listChannels: vi.fn(async () => []),
}))

afterEach(cleanup)

const shopWithout = (over: Record<string, unknown>): ShopContext => {
  const base = makeCtx()
  return { ...base, shop: { ...base.shop, ...over } } as ShopContext
}
const plan = (ctx: ShopContext) => planFor({ ...ctx, materials: ctx.materials as never })

describe('the setup notice', () => {
  it('names the email or phone, and lands you in that box', async () => {
    const ctx = shopWithout({ email: null, phone: null })
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<SetupNotice plan={plan(ctx)} />} />
          <Route path="/settings" element={<Settings ctx={ctx} onSaved={() => {}} />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('setup-notice').textContent).toBe(
      '93% configured. Quotes go out with no way to reply to them. Still to do: add an email or phone.',
    )
    await userEvent.setup().click(screen.getByRole('link', { name: 'add an email or phone' }))
    const email = await screen.findByLabelText('Email on quotes')
    await waitFor(() => expect(document.activeElement).toBe(email))
    // Settings no longer calls it optional while the notice asks for it.
    expect(email.getAttribute('placeholder')).toBe('email or phone needed')
    // Typing either one settles it.
    await userEvent.setup().type(screen.getByLabelText('Phone'), '808')
    expect(email.getAttribute('placeholder')).toBe('optional')
  })

  it('is absent when nothing is missing', () => {
    const { container } = render(<MemoryRouter><SetupNotice plan={plan(makeCtx())} /></MemoryRouter>)
    expect(container.textContent).toBe('')
  })
})

describe('the setup guide agrees with the notice', () => {
  it('does not say finished while an email or phone is missing', async () => {
    const onLeave = vi.fn()
    render(
      <MemoryRouter>
        <Wizard ctx={shopWithout({ state: 'HI', email: null, phone: null })} fullName="CG" onSaved={() => {}} onLeave={onLeave} />
      </MemoryRouter>,
    )
    await screen.findByText('Almost finished.')
    await userEvent.setup().click(screen.getByRole('button', { name: 'add an email or phone' }))
    expect(onLeave).toHaveBeenCalledWith('/settings?tab=identity&field=id-email')
  })
})
