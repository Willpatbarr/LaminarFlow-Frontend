import { cleanup, screen, waitFor, within } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, wipeLocalData } from '@/sync'
import { deferred, listRoutes, page, TEAM } from '@/sync/testing/harness'
import { openApp } from '@/testing/app'
import { problem } from '@/testing/fetch'

// An address that names something the account does not have: the tab says so,
// and the page has a link out (LFW-82).
let disconnect: () => void

beforeEach(() => {
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    cleanup()
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

const NOPE = '00000000-0000-4000-8000-000000000000'

const main = () => within(screen.getByRole('main'))

describe('a page for something that is not there', () => {
    it.each([
        { path: `/tickets/${NOPE}`, heading: 'Ticket not found', title: 'Ticket not found', back: '/tickets' },
        { path: `/documents/${NOPE}`, heading: 'Document not found', title: 'Document not found', back: '/documents' },
        { path: `/teams/${NOPE}`, heading: 'Team not found', title: 'Team not found', back: '/tickets' },
        { path: `/teams/${NOPE}/settings`, heading: 'Team not found', title: 'Team not found', back: '/tickets' },
        { path: `/teams/${NOPE}/aspect-types`, heading: 'Team not found', title: 'Team not found', back: '/tickets' },
        { path: `/epics/${NOPE}`, heading: 'Not found', title: 'Epic not found', back: '/epics' },
        { path: `/sprints/${NOPE}`, heading: 'Not found', title: 'Sprint not found', back: '/sprints' },
        { path: `/milestones/${NOPE}`, heading: 'Not found', title: 'Milestone not found', back: '/milestones' },
    ])('$path is titled "$title" and links to $back', async ({ path, heading, title, back }) => {
        await openApp(path, listRoutes())

        expect(await screen.findByRole('heading', { name: heading, level: 1 })).toBeInTheDocument()
        await waitFor(() => expect(document.title).toBe(`${title} · LaminarFlow`))
        expect(main().getAllByRole('link').map((link) => link.getAttribute('href'))).toContain(back)
    })

    it('says so for an aspect type the server does not have', async () => {
        await openApp(`/teams/${TEAM.id}/aspect-types/${NOPE}`, {
            ...listRoutes(),
            [`GET /api/v1/aspect-types/${NOPE}`]: () => problem(404, 'aspect_type_not_found'),
        })

        expect(await screen.findByText('This aspect type does not exist.')).toBeInTheDocument()
        await waitFor(() => expect(document.title).toBe('Aspect type not found · LaminarFlow'))
        expect(main().getByRole('link', { name: '← Aspect types' })).toHaveAttribute('href', `/teams/${TEAM.id}/aspect-types`)
    })

    it('does not say so while the lists are still loading', async () => {
        const tickets = deferred()
        await openApp(`/tickets/${NOPE}`, { ...listRoutes(), 'GET /api/v1/tickets': () => tickets.promise })

        await screen.findByRole('main')
        expect(document.title).toBe('LaminarFlow')

        tickets.resolve(page([]))
        await waitFor(() => expect(document.title).toBe('Ticket not found · LaminarFlow'))
    })
})
