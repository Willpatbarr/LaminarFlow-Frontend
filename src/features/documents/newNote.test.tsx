import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, wipeLocalData } from '@/sync'
import { doc, listRoutes, PROJECT, TEAM } from '@/sync/testing/harness'
import { openApp } from '@/testing/app'
import { bodyOf, ok } from '@/testing/fetch'

// LFW-2: "New note" from anywhere, as the Swift app's palette has it: a normal document in
// the project a new ticket would start in, opened with its title ready to type.

let disconnect: () => void
beforeEach(() => {
    disconnect = connectSyncToSession()
})
afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

async function fromPalette(url: string, heading: string, typed: string) {
    const created: Record<string, unknown>[] = []
    const history = await openApp(url, {
        ...listRoutes(),
        'POST /api/v1/search/list': () => ok({ items: [], next_cursor: null, has_more: false }),
        'POST /api/v1/documents': async (request: Request) => {
            const sent = await bodyOf(request)
            created.push(sent)
            return ok({ ...doc({ id: 'd-new' }), ...sent }, 201)
        },
    })
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: heading, level: 1 })
    await user.keyboard('{Control>}k{/Control}')
    const dialog = within(await screen.findByRole('dialog', { name: 'Search' }))
    await user.type(dialog.getByRole('combobox'), typed)
    return { history, user, dialog, created }
}

describe('New note', () => {
    it('is offered in the palette, apart from New document', async () => {
        const { dialog, user } = await fromPalette('/tickets', 'Tickets', 'note')
        expect(dialog.getByRole('option', { name: 'New note' })).toBeInTheDocument()
        expect(dialog.queryByRole('option', { name: 'New document' })).toBeNull()
        await user.clear(dialog.getByRole('combobox'))
        await user.type(dialog.getByRole('combobox'), 'new')
        expect(dialog.getByRole('option', { name: 'New note' })).toBeInTheDocument()
        expect(dialog.getByRole('option', { name: 'New document' })).toBeInTheDocument()
    })

    it('makes a document in the project in view and opens it with the title focused', async () => {
        const { history, user, created } = await fromPalette(`/projects/${PROJECT.id}`, 'Launch', 'new note')
        await user.keyboard('{Enter}')
        await waitFor(() => expect(history.get()).toMatch(/^\/documents\/.+/))
        expect(await screen.findByLabelText('Document title')).toHaveFocus()
        await waitFor(() => expect(created).toHaveLength(1))
        expect(created[0]).toMatchObject({ type: 'normal', project_id: PROJECT.id, team_id: null })
    })

    it("with no project in view, starts where a new ticket would: the team's only project", async () => {
        const { history, user, created } = await fromPalette('/tickets', 'Tickets', 'new note')
        await user.keyboard('{Enter}')
        await waitFor(() => expect(history.get()).toMatch(/^\/documents\/.+/))
        expect(await screen.findByLabelText('Document title')).toHaveFocus()
        await waitFor(() => expect(created).toHaveLength(1))
        expect(created[0]).toMatchObject({ project_id: PROJECT.id })
        expect(TEAM.id).toBe(PROJECT.team_id)
    })
})
