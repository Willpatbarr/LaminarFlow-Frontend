import { render, screen, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RequestReviewDialog } from '@/features/review/RequestReviewDialog'
import { clearMembers } from '@/features/members/members'
import { connectSyncToSession, wipeLocalData } from '@/sync'
import { listRoutes, ME, ticket } from '@/sync/testing/harness'
import { openApp } from '@/testing/app'
import { bodyOf, ok, stubFetch } from '@/testing/fetch'
import { expectProperty, openProperty } from '@/testing/properties'

// An assignee or a reviewer must be in the team concerned (ADR 0009): the pickers offer only
// that team's people. Names of others still read where the server lets them be seen.

const person = (id: string, name: string) => ({
    account_id: id,
    display_name: name,
    email: `${name.split(' ')[0].toLowerCase()}@x.test`,
    role: 'member',
    created_at: '2026-01-01T00:00:00Z',
})

// The whole list is everyone who shares a team with the viewer; filtered to one team, only its people.
const filters: unknown[] = []
const MEMBERS = {
    'POST /api/v1/members/list': async (request: Request) => {
        const body = await bodyOf(request)
        filters.push(body.filter ?? null)
        const team = body.filter?.conditions?.[0]
        const everyone = [person(ME, 'Ada Lovelace'), person('acc-sam', 'Sam Ortiz'), person('acc-ola', 'Ola Other')]
        const items = team?.field === 'team' && team.value === 'team-1' ? everyone.slice(0, 2) : everyone
        return ok({ items, has_more: false, next_cursor: null })
    },
}

let disconnect = () => {}
beforeEach(() => {
    filters.length = 0
    clearMembers()
    disconnect = connectSyncToSession()
})
afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

describe('the assignee picker', () => {
    it("offers only the ticket's team, and still names an assignee from elsewhere", async () => {
        await openApp('/tickets/t-1', { ...listRoutes([ticket({ assignee_id: 'acc-ola' })]), ...MEMBERS })
        await vi.waitFor(async () => expectProperty('Assignee', 'Ola Other'))
        const list = await openProperty(userEvent.setup(), 'Assignee')
        const names = within(list).getAllByRole('option').map((option) => option.textContent?.trim())
        expect(names).toContain('Sam Ortiz')
        expect(names).toContain('Ada Lovelace (you)')
        // Ola is the current value, so the select has an option for it, but not as a team member to pick.
        expect(names.filter((name) => name === 'Ola Other')).toHaveLength(1)
        expect(filters).toContainEqual({ op: 'and', conditions: [{ field: 'team', op: 'eq', value: 'team-1' }] })
    })

    it('falls back to "Someone else" for an assignee nobody can name', async () => {
        await openApp('/tickets/t-1', { ...listRoutes([ticket({ assignee_id: 'acc-gone' })]), ...MEMBERS })
        await vi.waitFor(async () => expectProperty('Assignee', 'Someone else'))
        const list = await openProperty(userEvent.setup(), 'Assignee')
        expect(within(list).queryByRole('option', { name: 'Ola Other' })).toBeNull()
    })
})

describe('the reviewer picker', () => {
    const props = { documentId: 'd-1', fieldId: null, quote: 'Hello', start: 0, end: 5, accountId: ME, onDone: () => {}, onClose: () => {} }

    it("offers only the document's team", async () => {
        stubFetch(MEMBERS)
        render(() => <RequestReviewDialog {...props} teamId="team-1" />)
        expect(await screen.findByRole('checkbox', { name: /Sam Ortiz/ })).toBeInTheDocument()
        expect(screen.queryByRole('checkbox', { name: /Ola Other/ })).toBeNull()
        expect(screen.queryByRole('checkbox', { name: /Ada Lovelace/ })).toBeNull()
    })

    it('offers every teammate for a document of no team', async () => {
        stubFetch(MEMBERS)
        render(() => <RequestReviewDialog {...props} teamId={null} />)
        expect(await screen.findByRole('checkbox', { name: /Ola Other/ })).toBeInTheDocument()
        expect(screen.getByRole('checkbox', { name: /Sam Ortiz/ })).toBeInTheDocument()
    })
})
