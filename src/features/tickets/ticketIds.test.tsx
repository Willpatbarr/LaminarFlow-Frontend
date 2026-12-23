import { screen, waitFor, within } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, renameProject, sync, wipeLocalData } from '@/sync'
import { BOARD, listRoutes, PROJECT, ticket } from '@/sync/testing/harness'
import { openApp } from '@/testing/app'
import { ok } from '@/testing/fetch'

// A ticket's id (LAU-7) on its list row, its board card and its page, through
// the real route tree and store with only fetch stubbed.

let disconnect = () => {}

beforeEach(() => {
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

const TICKETS = [
    ticket({ id: 't-1', title: 'Numbered', status_id: 's-todo', position: 1024, number: 7 }),
    // Not numbered by the server (made around the API): no id at all.
    ticket({ id: 't-2', title: 'Unnumbered', status_id: 's-todo', position: 2048, number: null }),
]

const ROUTES = {
    ...listRoutes(TICKETS, [], [BOARD]),
    'PUT /api/v1/projects/p-1': () => ok({ ...PROJECT, key: 'MOB' }),
}

const rowOf = (title: string) => screen.getByRole('link', { name: title }).closest('li') as HTMLElement

describe('ticket ids', () => {
    it('shows the id before the title on a list row, nothing for a ticket without a number, and follows a new key', async () => {
        await openApp('/tickets', ROUTES)
        await waitFor(() => expect(screen.getByRole('link', { name: 'Numbered' })).toBeInTheDocument())

        const numbered = rowOf('Numbered')
        const id = numbered.querySelector('[data-ticket-id]')
        expect(id).toHaveTextContent('LAU-7')
        // Before the title, and part of what describes the row's link.
        const title = within(numbered).getByText('Numbered')
        expect(id!.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(screen.getByRole('link', { name: 'Numbered' })).toHaveAccessibleDescription(/LAU-7/)

        const unnumbered = rowOf('Unnumbered')
        expect(unnumbered.querySelector('[data-ticket-id]')).toBeNull()
        expect(unnumbered.textContent).not.toMatch(/undefined|null/)
        // Only the unseen room that keeps the titles lined up.
        expect(unnumbered.querySelector('.ticket-id__room')).toHaveAttribute('aria-hidden', 'true')
        expect(unnumbered.querySelector('.ticket-id__text')).toBeNull()

        // The project's letters change (here by a rename that sets them): every id follows.
        await renameProject('p-1', 'Launch')
        await waitFor(() => expect(rowOf('Numbered').querySelector('[data-ticket-id]')).toHaveTextContent('MOB-7'))
        expect(sync.projects[0].key).toBe('MOB')
    })

    it('names a row’s Edit and Archive by id and title, so two tickets with one title differ (LFW-112)', async () => {
        const twins = [
            ticket({ id: 't-1', title: 'Same', status_id: 's-todo', number: 7 }),
            ticket({ id: 't-2', title: 'Same', status_id: 's-todo', number: 8 }),
            ticket({ id: 't-3', title: 'Unnumbered', status_id: 's-todo', number: null }),
        ]
        await openApp('/tickets', listRoutes(twins, [], [BOARD]))
        for (const name of ['LAU-7 Same', 'LAU-8 Same', 'Unnumbered']) {
            expect(await screen.findByRole('button', { name: `Edit ${name}` })).toBeInTheDocument()
            expect(screen.getByRole('button', { name: `Archive ${name}` })).toBeInTheDocument()
        }
    })

    it('shows the id on a board card', async () => {
        await openApp('/boards/b-1', ROUTES)
        const column = await screen.findByRole('region', { name: 'To Do' })
        await waitFor(() => expect(within(column).getByRole('link', { name: 'Numbered' })).toBeInTheDocument())
        const card = within(column).getByRole('link', { name: 'Numbered' }).closest('li') as HTMLElement
        expect(card.querySelector('[data-ticket-id]')).toHaveTextContent('LAU-7')
        const other = within(column).getByRole('link', { name: 'Unnumbered' }).closest('li') as HTMLElement
        expect(other.querySelector('[data-ticket-id]')).toBeNull()
    })

    it('shows the id above the title on the ticket page', async () => {
        await openApp('/tickets/t-1', ROUTES)
        await waitFor(() => expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Numbered'))
        expect(document.querySelector('.ticket__head [data-ticket-id]')).toHaveTextContent('LAU-7')
    })
})
