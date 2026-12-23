import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, sync, updateTicket, wipeLocalData } from '@/sync'
import { deferred, doc, listRoutes, page, PROJECT, TEAM, ticket } from '@/sync/testing/harness'
import { ME_BODY, openApp, type Routes } from '@/testing/app'
import { bodyOf, ok, problem } from '@/testing/fetch'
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

const PREVIEW = `GET /api/v1/projects/${PROJECT.id}/delete-preview`
// A backend from before the delete preview answers its path as any unknown one: 404 not_found.
const oldBackend = () => problem(404, 'not_found')

async function openDelete(routes: Routes, me: object = ME_BODY) {
    const user = userEvent.setup()
    // Unless a test says otherwise, the server is one without the preview, as the live one is.
    const old = Object.fromEntries(['p-1', 'p-2', 'p-3'].map((id) => [`GET /api/v1/projects/${id}/delete-preview`, oldBackend]))
    await openApp(SETTINGS, { ...old, ...routes }, me)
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
        // Once the server has said it has no ticket either: one confirm, no name.
        await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeEnabled())
        expect(
            within(dialog).getByText(
                "This project has no open tickets. Its epics, sprints, milestones and archived tickets are deleted too, and can't be brought back. Its boards, document folders and saved views, including other people's, are deleted too, and its box comes off every dashboard.",
            ),
        ).toBeInTheDocument()
        expect(within(dialog).queryByRole('textbox')).toBeNull()
        await user.click(within(dialog).getByRole('button', { name: 'Delete project' }))

        await waitFor(() => expect(del).toHaveBeenCalledTimes(1))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        await waitFor(() => expect(within(section).queryByText('Launch')).toBeNull())
        expect(sync.projects.find((project) => project.id === PROJECT.id)).toBeUndefined()
        await waitFor(() => expect(within(section).getByRole('status')).toHaveTextContent('Launch is deleted.'))
        // With no row left, the section's heading takes the focus.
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
                /^2 tickets are deleted for good, with all comments and files\. So are the project's epics, sprints, milestones and archived tickets\. /,
            ),
        ).toBeInTheDocument()
        expect(within(dialog).getByText('Its document is kept, in Core, outside any folder.')).toBeInTheDocument()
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
        await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeEnabled())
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

// The ticket check (review of LFW-2): the local store holds no archived tickets and can be
// behind the server, so a project with none here is asked about before the name is skipped.
const OTHER = { id: 'p-2', team_id: 'team-1', name: 'Atlas', key: 'ATL', board_id: null, columns: [] }

function ticketCheck(answer: (body: Record<string, unknown>) => Response | Promise<Response>, seen: unknown[] = []) {
    return {
        'POST /api/v1/tickets/list': async (request: Request) => {
            const body = (await bodyOf(request)) as Record<string, unknown>
            // The load lists every ticket; the check asks for one, of this project.
            if (body.limit !== 1) return page([])
            seen.push(body)
            return answer(body)
        },
    }
}

describe('the server is asked when no ticket is here', () => {
    it('asks for the name when the server has a ticket the store does not', async () => {
        const seen: unknown[] = []
        const del = vi.fn(() => new Response(null, { status: 204 }))
        const { user, section } = await openDelete({
            ...listRoutes(),
            ...ticketCheck(() => page([ticket({ id: 't-9' })]), seen),
            [DELETE]: del,
        })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        expect(await within(dialog).findByLabelText('Type Launch to delete it')).toBeInTheDocument()
        expect(within(dialog).getByText(/^Its tickets are deleted for good, with all comments and files\./)).toBeInTheDocument()
        expect(seen).toEqual([{ filter: { field: 'project', op: 'eq', value: PROJECT.id }, limit: 1 }])
        const confirm = within(dialog).getByRole('button', { name: 'Delete project' })
        expect(confirm).toBeDisabled()
        await user.type(within(dialog).getByLabelText('Type Launch to delete it'), 'Launch')
        await user.click(confirm)
        await waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    })

    it('keeps the name field and Delete off while the server is being asked', async () => {
        const answer = deferred()
        const { user, section } = await openDelete({ ...listRoutes(), ...ticketCheck(() => answer.promise) })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        expect(within(dialog).getByLabelText('Type Launch to delete it')).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeDisabled()
        answer.resolve(page([]) as Response)
        await waitFor(() => expect(within(dialog).queryByLabelText('Type Launch to delete it')).toBeNull())
        expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeEnabled()
    })

    it.each([
        ['the server fails', () => problem(500, 'internal')],
        ['there is no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ])('asks for the name when %s', async (_, answer) => {
        const { section, user } = await openDelete({ ...listRoutes(), ...ticketCheck(answer as () => Response) })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        // Still there once the answer is in.
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(within(dialog).getByLabelText('Type Launch to delete it')).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeDisabled()
    })
})

describe('what the dialog says', () => {
    it('names the boards, folders and saved views too, and screen readers hear every line', async () => {
        const { user, section } = await openDelete({ ...listRoutes([], [doc({ id: 'd-1' })]) })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        const boards =
            "Its boards, document folders and saved views, including other people's, are deleted too, and its box comes off every dashboard."
        await waitFor(() => expect(dialog).toHaveAccessibleDescription(expect.stringContaining(boards)))
        expect(dialog).toHaveAccessibleDescription(expect.stringContaining('This project has no open tickets.'))
        expect(dialog).toHaveAccessibleDescription(expect.stringContaining('Its document is kept, in Core, outside any folder.'))
    })

    it('says how many unsent changes to the project will be lost', async () => {
        const put = deferred()
        const { user, section } = await openDelete({
            ...listRoutes([ticket({ id: 't-1' })]),
            [`PUT /api/v1/tickets/t-1`]: () => put.promise,
        })
        await within(section).findByText('Launch')
        await updateTicket('t-1', { title: 'Changed here' })
        await user.click(within(section).getByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        expect(within(dialog).getByText('1 unsent change to this project will be lost.')).toBeInTheDocument()
        expect(dialog).toHaveAccessibleDescription(expect.stringContaining('1 unsent change to this project will be lost.'))
    })

    it('says nothing about unsent changes when there are none', async () => {
        const { user, section } = await openDelete({ ...listRoutes() })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        expect(within(dialog).queryByText(/unsent/)).toBeNull()
    })
})

describe('focus after a delete', () => {
    const ZEPHYR = { id: 'p-3', team_id: 'team-1', name: 'Zephyr', key: 'ZEP', board_id: null, columns: [] }
    const three = (del: () => Response) => ({
        ...listRoutes(),
        'POST /api/v1/projects/list': () => page([PROJECT, OTHER, ZEPHYR]),
        [DELETE]: del,
        [`DELETE /api/v1/projects/${ZEPHYR.id}`]: del,
    })

    it('goes to the row that took its place', async () => {
        const { user, section } = await openDelete(three(() => new Response(null, { status: 204 })))
        // Sorted by name: Atlas, Launch, Zephyr. Deleting Launch puts Zephyr in its place.
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const confirm = within(await screen.findByRole('dialog', { name: 'Delete “Launch”' })).getByRole('button', { name: 'Delete project' })
        await waitFor(() => expect(confirm).toBeEnabled())
        await user.click(confirm)
        await waitFor(() => expect(within(section).queryByText('Launch')).toBeNull())
        await waitFor(() => expect(within(section).getByRole('button', { name: 'Edit Zephyr' })).toHaveFocus())
    })

    it('goes to the row before when the last row goes', async () => {
        const { user, section } = await openDelete(three(() => new Response(null, { status: 204 })))
        await user.click(await within(section).findByRole('button', { name: 'Delete Zephyr' }))
        const confirm = within(await screen.findByRole('dialog', { name: 'Delete “Zephyr”' })).getByRole('button', { name: 'Delete project' })
        await waitFor(() => expect(confirm).toBeEnabled())
        await user.click(confirm)
        await waitFor(() => expect(within(section).queryByText('Zephyr')).toBeNull())
        await waitFor(() => expect(within(section).getByRole('button', { name: 'Edit Launch' })).toHaveFocus())
    })
})

// What a delete would take, counted by the server, archived tickets included: no list shows
// archived tickets, so without it a project of archived tickets alone went after one confirm.
function preview(counts: Partial<Record<'open' | 'archived', number>> & Record<string, number> = {}) {
    const { open = 0, archived = 0, ...rest } = counts
    return ok({
        tickets: { open, archived },
        epics: 0,
        sprints: 0,
        milestones: 0,
        boards: 1,
        folders: 0,
        saved_views: 0,
        documents_kept: 0,
        ...rest,
    })
}

describe('the delete preview', () => {
    async function openWith(answer: () => Response | Promise<Response>, seen: unknown[] = []) {
        const del = vi.fn(() => new Response(null, { status: 204 }))
        const { user, section } = await openDelete({
            ...listRoutes(),
            ...ticketCheck(() => page([]), seen),
            [PREVIEW]: answer,
            [DELETE]: del,
        })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        return { user, dialog, del }
    }

    it('asks for the name when every ticket is archived, and counts them', async () => {
        const seen: unknown[] = []
        const { user, dialog, del } = await openWith(() => preview({ archived: 2 }), seen)
        expect(
            await within(dialog).findByText(
                '2 archived tickets are deleted for good, with all comments and files. Its board is deleted too, and its box comes off every dashboard.',
            ),
        ).toBeInTheDocument()
        const confirm = within(dialog).getByRole('button', { name: 'Delete project' })
        expect(confirm).toBeDisabled()
        await user.type(within(dialog).getByLabelText('Type Launch to delete it'), 'Launch')
        await user.click(confirm)
        await waitFor(() => expect(del).toHaveBeenCalledTimes(1))
        // The preview settles it; the open-ticket list is not asked.
        expect(seen).toEqual([])
    })

    it('deletes after one confirm when the server counts no ticket at all', async () => {
        const { user, dialog, del } = await openWith(() => preview())
        expect(
            await within(dialog).findByText('This project has no tickets. Its board is deleted too, and its box comes off every dashboard.'),
        ).toBeInTheDocument()
        await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeEnabled())
        expect(within(dialog).queryByRole('textbox')).toBeNull()
        await user.click(within(dialog).getByRole('button', { name: 'Delete project' }))
        await waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    })

    it('says the exact counts in the same sentences', async () => {
        const { dialog } = await openWith(() =>
            preview({ open: 3, archived: 1, epics: 1, sprints: 2, boards: 2, folders: 1, saved_views: 3, documents_kept: 2 }),
        )
        expect(
            await within(dialog).findByText(
                "3 tickets and 1 archived ticket are deleted for good, with all comments and files. So are the project's epic and 2 sprints. Its 2 boards, document folder and 3 saved views are deleted too, and its box comes off every dashboard.",
            ),
        ).toBeInTheDocument()
        expect(within(dialog).getByText('Its 2 documents are kept, in Core, outside any folder.')).toBeInTheDocument()
        expect(within(dialog).getByLabelText('Type Launch to delete it')).toBeInTheDocument()
    })

    it.each([
        [3, 2, "Its board and 3 saved views, including other people's, are deleted too"],
        [3, 1, "Its board and 3 saved views, including someone else's, are deleted too"],
        [1, 1, "Its board and saved view, which is someone else's, are deleted too"],
        [2, 0, 'Its board and 2 saved views are deleted too'],
    ])('with %i saved views, %i of them not mine, says whose they are', async (views, others, sentence) => {
        const { dialog } = await openWith(() => preview({ saved_views: views, saved_views_others: others }))
        expect(
            await within(dialog).findByText(`This project has no tickets. ${sentence}, and its box comes off every dashboard.`),
        ).toBeInTheDocument()
    })

    it('says what goes with a project of no tickets', async () => {
        const { dialog } = await openWith(() => preview({ milestones: 1, boards: 0 }))
        expect(
            await within(dialog).findByText(
                "This project has no tickets. Its milestone is deleted too, and can't be brought back. Its box comes off every dashboard.",
            ),
        ).toBeInTheDocument()
    })

    it('falls back to asking for one open ticket when the server has no preview (404)', async () => {
        const seen: unknown[] = []
        const { dialog } = await openWith(oldBackend, seen)
        await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeEnabled())
        expect(within(dialog).queryByRole('textbox')).toBeNull()
        expect(seen).toEqual([{ filter: { field: 'project', op: 'eq', value: PROJECT.id }, limit: 1 }])
    })

    it.each([
        ['the server fails', () => problem(500, 'internal')],
        ['there is no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
        ['the project is gone', () => problem(404, 'project_not_found')],
        ['the answer has no counts', () => ok({})],
        ['a count is not a number', () => preview({ open: '3' as unknown as number })],
        ['a count is missing', () => ok({ tickets: { open: 0, archived: 0 }, epics: 0 })],
        ['saved_views_others is not a number', () => preview({ saved_views_others: -1 })],
    ])('asks for the name when %s', async (_, answer) => {
        const seen: unknown[] = []
        const { dialog } = await openWith(answer as () => Response, seen)
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(within(dialog).getByLabelText('Type Launch to delete it')).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeDisabled()
        expect(seen).toEqual([])
    })

    it('asks for the name while the preview is coming', async () => {
        const answer = deferred()
        const { dialog } = await openWith(() => answer.promise)
        expect(within(dialog).getByLabelText('Type Launch to delete it')).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeDisabled()
        answer.resolve(preview() as Response)
        await waitFor(() => expect(within(dialog).queryByLabelText('Type Launch to delete it')).toBeNull())
    })

    it('keeps asking for the name when this copy holds a ticket the server does not count', async () => {
        const del = vi.fn(() => new Response(null, { status: 204 }))
        const { user, section } = await openDelete({ ...listRoutes([ticket({ id: 't-1' })]), [PREVIEW]: () => preview(), [DELETE]: del })
        await user.click(await within(section).findByRole('button', { name: 'Delete Launch' }))
        const dialog = await screen.findByRole('dialog', { name: 'Delete “Launch”' })
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(within(dialog).getByLabelText('Type Launch to delete it')).toBeInTheDocument()
    })
})
