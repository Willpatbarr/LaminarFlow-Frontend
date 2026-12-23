import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ICON_PATHS } from '@/components/ui/icons/Icon'
import { connectSyncToSession, wipeLocalData } from '@/sync'
import { FakeWebSocket } from '@/sync/testing/fakeSocket'
import { listRoutes, page, PROJECT, TEAM, ticket } from '@/sync/testing/harness'
import { openApp, type Routes } from '@/testing/app'
import { bodyOf, ok } from '@/testing/fetch'

import { apply, cloneBoxes } from './change'
import { forgetBoards } from './connect'
import type { Box, Change } from './layout'

// The dashboard through the real route tree, store and engine, with only fetch stubbed and a
// server that applies changes by the same rules the real one does.

let disconnect = () => {}

beforeEach(() => {
    localStorage.clear()
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    disconnect()
    forgetBoards()
    await wipeLocalData()
    localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

const P = '00000000-0000-4000-8000-00000000000a'
const Q = '00000000-0000-4000-8000-00000000000b'
const OTHER_TEAM = {
    ...TEAM,
    id: 'team-2',
    name: 'Garden',
    statuses: [{ id: 's-idea', name: 'Ideas', color: 'violet', position: 1, category: 'not_started' }],
}
const LAUNCH = { ...PROJECT, id: P, name: 'Launch', key: 'LAU' }
const GARDEN = { ...PROJECT, id: Q, team_id: 'team-2', name: 'Garden Plan', key: 'GAR' }

const TICKETS = [
    ticket({ id: 't-1', project_id: P, title: 'Write the outbox', number: 1, status_id: 's-todo', position: 2 }),
    ticket({ id: 't-2', project_id: P, title: 'Ship the board', number: 2, status_id: 's-todo', position: 1 }),
    ticket({ id: 't-3', project_id: P, title: 'Done already', number: 3, status_id: 's-done' }),
    ticket({ id: 't-4', project_id: Q, title: 'Plant tomatoes', number: 1, status_id: 's-idea' }),
    ticket({ id: 't-5', project_id: Q, title: 'Water', number: 2, status_id: 's-idea' }),
]

type Server = { version: number; projects: Box[]; sent: Change[][] }

function server(projects: Box[] = []): Server {
    return { version: projects.length > 0 ? 1 : 0, projects, sent: [] }
}

function routes(held: Server, extra: Routes = {}): Routes {
    return {
        ...listRoutes(TICKETS, [], [], { milestones: [{ id: 'm-1', project_id: P, name: 'Beta', description: '', target_date: '2027-01-14' }] }),
        'POST /api/v1/teams/list': () => page([TEAM, OTHER_TEAM]),
        'POST /api/v1/projects/list': () => page([LAUNCH, GARDEN]),
        'GET /api/v1/dashboard': () => ok({ version: held.version, projects: held.projects, updated_at: null }),
        'POST /api/v1/dashboard/changes': async (request) => {
            const { changes } = (await bodyOf(request)) as { changes: Change[] }
            held.sent.push(changes)
            const next = cloneBoxes(held.projects)
            const skipped: number[] = []
            changes.forEach((change, i) => {
                if (!apply(change, next)) skipped.push(i)
            })
            if (skipped.length < changes.length) {
                held.version += 1
                held.projects = next
            }
            return ok({ dashboard: { version: held.version, projects: held.projects, updated_at: null }, skipped })
        },
        ...extra,
    }
}

const box = (name: string) => screen.findByRole('region', { name })

describe('the dashboard', () => {
    it('starts empty, as the first page', async () => {
        await openApp('/', routes(server()))
        expect(await screen.findByRole('heading', { name: 'Dashboard', level: 1 })).toBeInTheDocument()
        expect(await screen.findByRole('button', { name: 'Add a project' })).toBeInTheDocument()
        expect(screen.getByText('Add a project')).toBeInTheDocument()
        expect(screen.queryByRole('region', { name: 'Launch' })).toBeNull()
        expect(document.title).toBe('Dashboard · LaminarFlow')
        const nav = within(screen.getByRole('complementary'))
        expect(nav.getAllByRole('link')[0]).toHaveAccessibleName(/^Dashboard/)
        expect(nav.getByRole('link', { name: /^Tickets/ })).toHaveAttribute('href', '/tickets')
    })

    it('adds a project from any team, then a count that is sent as a change', async () => {
        const held = server()
        await openApp('/', routes(held))
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Add a project' }))
        const panel = await screen.findByRole('dialog', { name: 'Add a project' })
        // Every team's projects, by name, with their team.
        expect(within(panel).getAllByRole('button').map((b) => b.textContent)).toEqual(['Done', 'Garden PlanGarden', 'LaunchCore'])
        // A project wears the project icon; the folder is only for document folders (LKIT-1).
        const icon = within(panel).getByRole('button', { name: /Garden Plan/ }).querySelector('svg path')
        expect(icon).toHaveAttribute('d', ICON_PATHS.project)
        await user.click(within(panel).getByRole('button', { name: /Garden Plan/ }))

        const added = await screen.findByRole('dialog', { name: 'Add to Garden Plan' })
        await user.click(within(added).getByRole('button', { name: /Ticket count/ }))
        // It starts on the first status with unfinished tickets, and asks which.
        const which = await screen.findByRole('dialog', { name: 'Which status?' })
        expect(within(which).getByRole('radio', { name: /Ideas/ })).toHaveAttribute('aria-checked', 'true')
        await user.click(within(which).getByRole('button', { name: 'Done' }))

        const garden = await box('Garden Plan')
        expect(within(garden).getByRole('link', { name: '2 tickets in Ideas' })).toHaveAttribute('href', `/projects/${Q}`)
        await waitFor(() => expect(held.sent.flat().map((change) => change.do)).toEqual(['add_project', 'add_piece']))
        expect(held.projects[0]).toMatchObject({ project_id: Q, hue: 'teal', symbol: 'folder.fill' })
    })

    it('shows each kind of piece, and opens what it shows', async () => {
        const held = server([
            {
                project_id: P,
                hue: 'blue',
                symbol: 'globe',
                pieces: [
                    { id: 'a0000000-0000-4000-8000-000000000001', kind: 'list', status_id: 's-todo' },
                    { id: 'a0000000-0000-4000-8000-000000000002', kind: 'milestone' },
                    { id: 'a0000000-0000-4000-8000-000000000004', kind: 'pin', pin: { type: 'ticket', id: 't-3' } },
                    { id: 'a0000000-0000-4000-8000-000000000005', kind: 'pin', pin: { type: 'link', url: 'https://example.com', title: 'Site' } },
                    { id: 'a0000000-0000-4000-8000-000000000006', kind: 'weather', city: 'Lisbon' },
                ],
            },
            { project_id: Q, hue: 'green', symbol: 'leaf.fill', pieces: [{ id: 'a0000000-0000-4000-8000-000000000003', kind: 'progress', milestone_id: 'm-1' }] },
        ])
        await openApp('/', routes(held))
        const launch = await box('Launch')
        const head = await within(launch).findByRole('link', { name: 'To Do, 2 tickets' })
        expect(head).toHaveAttribute('href', `/projects/${P}`)
        // Board order: position, then id.
        expect(within(launch).getByRole('link', { name: 'LAU-2, Ship the board' })).toHaveAttribute('href', '/tickets/t-2')
        expect(within(launch).getByRole('link', { name: 'LAU-1, Write the outbox' })).toBeInTheDocument()
        expect(within(launch).getByRole('link', { name: 'Beta, No tickets yet, 14 Jan 2027' })).toHaveAttribute('href', '/milestones/m-1')
        expect(within(await box('Garden Plan')).getByRole('link', { name: 'Beta, no tickets yet' })).toBeInTheDocument()
        expect(within(launch).getByRole('link', { name: 'LAU-3, Done already' })).toHaveAttribute('href', '/tickets/t-3')
        const link = within(launch).getByRole('link', { name: 'Link, Site' })
        expect(link).toHaveAttribute('href', 'https://example.com')
        expect(link).toHaveAttribute('target', '_blank')
        // The piece this version does not know is not drawn.
        expect(launch.querySelectorAll('.dash-cell')).toHaveLength(4)
    })

    it('says what is gone instead of showing it', async () => {
        await openApp(
            '/',
            routes(
                server([
                    {
                        project_id: P,
                        hue: 'teal',
                        symbol: 'folder.fill',
                        pieces: [
                            { id: 'b0000000-0000-4000-8000-000000000001', kind: 'count', status_id: '00000000-0000-4000-8000-0000000000ff' },
                            { id: 'b0000000-0000-4000-8000-000000000002', kind: 'pin', pin: { type: 'document', id: '00000000-0000-4000-8000-0000000000fe' } },
                            { id: 'b0000000-0000-4000-8000-000000000003', kind: 'progress', milestone_id: '00000000-0000-4000-8000-0000000000fd' },
                        ],
                    },
                    { project_id: Q, hue: 'green', symbol: 'leaf.fill', pieces: [{ id: 'b0000000-0000-4000-8000-000000000004', kind: 'milestone' }] },
                ]),
            ),
        )
        const launch = await box('Launch')
        expect(await within(launch).findByText('Status deleted')).toBeInTheDocument()
        expect(within(launch).getByText('No longer here')).toBeInTheDocument()
        expect(within(launch).getByText('Milestone deleted')).toBeInTheDocument()
        expect(within(await box('Garden Plan')).getByText('No milestone yet')).toBeInTheDocument()
    })

    it('greys out what no longer fits, and moves and removes pieces in place', async () => {
        const ids = ['c0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000003']
        const held = server([
            {
                project_id: P,
                hue: 'teal',
                symbol: 'folder.fill',
                pieces: [
                    { id: ids[0], kind: 'list', status_id: 's-todo' },
                    { id: ids[1], kind: 'progress' },
                    { id: ids[2], kind: 'count', status_id: 's-done' },
                ],
            },
        ])
        await openApp('/', routes(held))
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Add or change pieces in Launch' }))
        const panel = await screen.findByRole('dialog', { name: 'Add to Launch' })
        expect(within(panel).getByRole('button', { name: /Milestone/ })).toBeDisabled()
        expect(within(panel).getByRole('button', { name: /Ticket list/ })).toBeDisabled()
        expect(within(panel).getByRole('button', { name: /Ticket count/ })).toBeEnabled()
        expect(within(panel).getByRole('button', { name: /Pin an item/ })).toBeEnabled()

        const launch = await box('Launch')
        expect(within(launch).getByRole('button', { name: 'Move the ticket list earlier' })).toBeDisabled()
        await user.click(within(launch).getByRole('button', { name: 'Move the ticket count earlier' }))
        await waitFor(() => expect(held.projects[0].pieces.map((one) => one.id)).toEqual([ids[0], ids[2], ids[1]]))
        await user.click(within(launch).getByRole('button', { name: 'Remove the progress bar' }))
        await waitFor(() => expect(held.projects[0].pieces.map((one) => one.id)).toEqual([ids[0], ids[2]]))
        expect(within(panel).getByRole('button', { name: /Milestone/ })).toBeEnabled()

        // Escape is Done.
        await user.keyboard('{Escape}')
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add to Launch' })).toBeNull())
        expect(screen.getByRole('button', { name: 'Add or change pieces in Launch' })).toHaveFocus()
    })

    it('takes a box off and puts it back with Undo', async () => {
        const held = server([
            { project_id: P, hue: 'teal', symbol: 'folder.fill', pieces: [{ id: 'd0000000-0000-4000-8000-000000000001', kind: 'count', status_id: 's-todo' }] },
            { project_id: Q, hue: 'green', symbol: 'leaf.fill', pieces: [] },
        ])
        await openApp('/', routes(held))
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Add or change pieces in Garden Plan' }))
        await user.click(await screen.findByRole('button', { name: 'Move this project earlier' }))
        await waitFor(() => expect(held.projects.map((one) => one.project_id)).toEqual([Q, P]))
        await user.click(screen.getByRole('button', { name: 'Remove this project from the dashboard' }))
        await waitFor(() => expect(held.projects.map((one) => one.project_id)).toEqual([P]))
        expect(await screen.findByText('Garden Plan is off the dashboard')).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Undo' }))
        await waitFor(() => expect(held.projects.map((one) => one.project_id)).toEqual([Q, P]))
        expect(await box('Garden Plan')).toBeInTheDocument()
    })

    it('sets a box’s colour and icon', async () => {
        const held = server([{ project_id: P, hue: 'teal', symbol: 'folder.fill', pieces: [] }])
        await openApp('/', routes(held))
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Add or change pieces in Launch' }))
        await user.click(await screen.findByRole('button', { name: /Color and icon/ }))
        const look = await screen.findByRole('dialog', { name: 'Color and icon' })
        await user.click(within(look).getByRole('radio', { name: 'Rust' }))
        await user.click(within(look).getByRole('radio', { name: 'Leaf' }))
        await waitFor(() => expect(held.projects[0]).toMatchObject({ hue: 'rust', symbol: 'leaf.fill' }))
        expect(within(look).getByRole('radio', { name: 'Rust' })).toHaveAttribute('aria-checked', 'true')
    })

    it('pins a link, and refuses what is not a web address', async () => {
        const held = server([{ project_id: P, hue: 'teal', symbol: 'folder.fill', pieces: [] }])
        await openApp('/', routes(held))
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Add a piece' }))
        await user.click(await screen.findByRole('button', { name: /Pin an item/ }))
        const pin = await screen.findByRole('dialog', { name: 'Pin what?' })
        // Plans first, then tickets and documents.
        expect(within(pin).getAllByRole('button').map((b) => b.textContent)).toContain('BetaMilestone')
        await user.click(within(pin).getByRole('button', { name: 'A link…' }))
        await user.type(within(pin).getByLabelText('Address'), 'javascript:alert(1)')
        expect(within(pin).getByText("That isn't a web address.")).toBeInTheDocument()
        expect(within(pin).getByRole('button', { name: 'Pin link' })).toBeDisabled()
        await user.clear(within(pin).getByLabelText('Address'))
        await user.type(within(pin).getByLabelText('Address'), 'example.com/notes')
        await user.type(within(pin).getByLabelText('Name'), 'Notes{Enter}')
        await waitFor(() =>
            expect(held.projects[0].pieces).toEqual([expect.objectContaining({ kind: 'pin', pin: { type: 'link', url: 'https://example.com/notes', title: 'Notes' } })]),
        )
    })

    it('shows a change made elsewhere as soon as it is announced', async () => {
        const held = server([{ project_id: Q, hue: 'green', symbol: 'leaf.fill', pieces: [] }])
        await openApp('/', routes(held))
        await box('Garden Plan')
        await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0))
        FakeWebSocket.last.hello()
        FakeWebSocket.last.receive({
            type: 'dashboard.updated',
            version: 3,
            dashboard: { version: 3, projects: [{ project_id: P, hue: 'violet', symbol: 'star.fill', pieces: [] }], updated_at: null },
        })
        const launch = await box('Launch')
        expect(within(launch).getByRole('button', { name: 'Add a piece' })).toBeInTheDocument()
        expect(screen.queryByRole('region', { name: 'Garden Plan' })).toBeNull()
        // An older copy does not undo it.
        FakeWebSocket.last.receive({ type: 'dashboard.updated', version: 2, dashboard: { version: 2, projects: [], updated_at: null } })
        expect(screen.getByRole('region', { name: 'Launch' })).toBeInTheDocument()
    })

    it('sends an old link to the ticket list on to /tickets, with what it carried', async () => {
        const history = await openApp('/?group=status&ticket=t-1#top', routes(server()))
        await waitFor(() => expect(history.get()).toBe('/tickets?group=status&ticket=t-1#top'))
        expect(await screen.findByRole('heading', { name: 'Tickets', level: 1 })).toBeInTheDocument()
    })
})
