import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, sync, wipeLocalData } from '@/sync'
import { doc, listRoutes, PROJECT, TEAM, ticket } from '@/sync/testing/harness'
import { ME_BODY, openApp, type Routes } from '@/testing/app'
import { problem } from '@/testing/fetch'
import { ALL_PERMISSIONS } from '@/testing/permissions'

// LFW-2: deleting a project from the team's settings, as the Swift app does: it says what goes
// and what stays, asks for the name when the project has tickets, and changes nothing here
// until the server says it is done. Against the real store and engine with only fetch stubbed.

let disconnect: () => void
beforeEach(() => {
    disconnect = connectSyncToSession()
})
afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

const SETTINGS = `/teams/${TEAM.id}/settings`
const DELETE = `DELETE /api/v1/projects/${PROJECT.id}`

async function openDelete(routes: Routes, me: object = ME_BODY) {
    const user = userEvent.setup()
    await openApp(SETTINGS, routes, me)
    const section = await screen.findByRole('region', { name: 'Projects' })
    return { user, section }
}

describe('deleting a project', () => {
    it('deletes one with no tickets after one confirm, and takes it off the page', async () => {
        const del = vi.fn(() => new Response(null, { status: 204 }))
        const { user, section } = await openDelete({ ...listRoutes(), [DELETE]: del })
        await within(section).findByText('Launch')

        await user.click(within(section).getByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        expect(
            within(dialog).getByText(
                "This project has no open tickets. Its epics, sprints, milestones and archived tickets are deleted too, and can't be brought back.",
            ),
        ).toBeInTheDocument()
        expect(within(dialog).queryByRole('textbox')).toBeNull()
        await user.click(within(dialog).getByRole('button', { name: 'Delete project' }))

        await waitFor(() => expect(del).toHaveBeenCalledTimes(1))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        await waitFor(() => expect(within(section).queryByText('Launch')).toBeNull())
        expect(sync.projects.find((project) => project.id === PROJECT.id)).toBeUndefined()
        await waitFor(() => expect(within(section).getByRole('status')).toHaveTextContent('Launch is deleted.'))
        // Its row's button had the focus; with no row left, the section's heading takes it.
        await waitFor(() => expect(within(section).getByRole('heading', { name: 'Projects' })).toHaveFocus())
    })

    it('asks for the name when the project has tickets, and says its documents are kept', async () => {
        const del = vi.fn(() => new Response(null, { status: 204 }))
        const { user, section } = await openDelete({
            ...listRoutes([ticket({ id: 't-1' }), ticket({ id: 't-2' })], [doc({ id: 'd-1' })]),
            [DELETE]: del,
        })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        expect(
            within(dialog).getByText(
                "2 tickets are deleted for good, with all comments and files. So are the project's epics, sprints, milestones and archived tickets.",
            ),
        ).toBeInTheDocument()
        expect(within(dialog).getByText('Its document is kept, in Core.')).toBeInTheDocument()
        const confirm = within(dialog).getByRole('button', { name: 'Delete project' })
        expect(confirm).toBeDisabled()

        const field = within(dialog).getByLabelText('Type Launch to delete it')
        await user.type(field, 'Lunch{Enter}')
        expect(confirm).toBeDisabled()
        expect(del).not.toHaveBeenCalled()
        await user.clear(field)
        await user.type(field, ' launch ')
        expect(confirm).toBeEnabled()
        await user.click(confirm)
        await waitFor(() => expect(del).toHaveBeenCalledTimes(1))
        await waitFor(() => expect(sync.tickets.filter((row) => row.project_id === PROJECT.id)).toHaveLength(0))
        // The documents stay, moved to the team.
        expect(sync.documents.find((row) => row.id === 'd-1')).toMatchObject({ project_id: null, team_id: TEAM.id })
    })

    it('Cancel sends nothing', async () => {
        const del = vi.fn(() => new Response(null, { status: 204 }))
        const { user, section } = await openDelete({ ...listRoutes(), [DELETE]: del })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(del).not.toHaveBeenCalled()
        expect(within(section).getByText('Launch')).toBeInTheDocument()
    })

    it.each([
        ['forbidden', () => problem(403, 'insufficient_scope'), "You don't have permission to delete this project."],
        ['gone', () => problem(404, 'project_not_found'), 'This project no longer exists.'],
        ['offline', () => Promise.reject(new TypeError('Failed to fetch')), "Can't reach the server. Check your connection and try again."],
        ['broken', () => problem(500, 'internal'), 'That did not work. The server had a problem; try again in a moment.'],
    ])('keeps the project and says why when the server refuses (%s)', async (_, answer, message) => {
        const { user, section } = await openDelete({ ...listRoutes(), [DELETE]: answer as () => Response })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        await user.click(within(dialog).getByRole('button', { name: 'Delete project' }))

        expect(await within(dialog).findByText(message)).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeEnabled()
        expect(sync.projects.find((project) => project.id === PROJECT.id)).toBeDefined()
        expect(within(section).getByText('Launch')).toBeInTheDocument()
    })

    it('is not offered without permission to change projects', async () => {
        const del = vi.fn(() => new Response(null, { status: 204 }))
        const { user, section } = await openDelete(
            { ...listRoutes(), [DELETE]: del },
            { ...ME_BODY, permissions: ALL_PERMISSIONS.filter((permission) => permission !== 'project:write') },
        )
        const button = await within(section).findByRole('button', { name: 'Delete Launch' })
        await user.click(button)
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(del).not.toHaveBeenCalled()
    })
})
