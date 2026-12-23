import { memoryHistory } from '@solidjs/router'
import { ICON_PATHS } from '@/components/ui/icons/Icon'
import { cleanup, render, screen, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { refresh } from '@/features/auth'
import { createAppRouter } from '@/router'
import { connectSyncToSession, stopSync, sync, wipeLocalData } from '@/sync'
import { BOARD, deferred, listRoutes, ME, page, TEAM, ticket } from '@/sync/testing/harness'
import { bodyOf, ok, problem, stubFetch } from '@/testing/fetch'
import { ALL_PERMISSIONS } from '@/testing/permissions'

// Saved views (LAM-118) through the real route tree, store and engine; only
// `fetch` is stubbed.

const me = {
    account_id: ME,
    via: 'session',
    email: 'ada@example.com',
    display_name: 'Ada Lovelace',
    workspace_id: 'ws-1',
    permissions: ALL_PERMISSIONS,
}
const stamp = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
const TODO = { op: 'and', conditions: [{ field: 'status', op: 'in', value: ['s-todo'] }] }
const TICKETS = [
    ticket({ id: 't-1', title: 'Pay by card', status_id: 's-todo', updated_at: '2026-01-03T00:00:00Z' }),
    ticket({ id: 't-2', title: 'Sign in', status_id: 's-doing', updated_at: '2026-01-02T00:00:00Z' }),
    ticket({ id: 't-3', title: 'Refund', status_id: 's-todo', updated_at: '2026-01-01T00:00:00Z' }),
]
const view = (overrides: Record<string, unknown>) => ({
    id: 'sv-1',
    team_id: 'team-1',
    project_id: 'p-1',
    board_id: null,
    layout: 'list',
    name: 'Todo only',
    is_shared: true,
    owner_account_id: 'acc-other',
    config: { filter: TODO, group: 'epic' },
    ...stamp,
    ...overrides,
})
const MINE = view({ id: 'sv-mine', name: 'My todo', is_shared: false, owner_account_id: ME })
const TEAMS = view({ id: 'sv-team', name: 'Team todo' })
const BOARD_VIEW = view({ id: 'sv-board', name: 'Todo board', layout: 'board', board_id: 'b-1', config: { filter: TODO } })

type Routes = Parameters<typeof stubFetch>[0]
let disconnect = () => {}

async function open(url: string, views: unknown[], routes: Routes = {}) {
    stubFetch({
        'GET /api/v1/auth/me': () => ok(me),
        ...listRoutes(TICKETS, [], [BOARD], { savedViews: views }),
        // The server answers a filter by running it: here, the one filter these tests use.
        'POST /api/v1/tickets/list': async (request) => {
            const { filter } = await bodyOf(request)
            return page(filter ? TICKETS.filter((t) => t.status_id === 's-todo') : TICKETS)
        },
        ...routes,
    })
    await refresh()
    const history = memoryHistory(url)
    const Router = createAppRouter(history)
    render(() => <Router />)
    return history
}

beforeEach(() => {
    disconnect = connectSyncToSession()
})
afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

const titles = () =>
    screen
        .getAllByRole('link')
        .filter((a) => a.classList.contains('table__row'))
        .map((a) => a.textContent ?? '')

describe('the sidebar', () => {
    it('lists the team\'s saved views, marking the private ones', async () => {
        await open('/tickets', [MINE, TEAMS])

        const mine = await screen.findByRole('link', { name: 'My todo, private view' })
        expect(mine).toHaveAttribute('href', '/views/sv-mine')
        expect(mine.querySelector('.side-nav__scope')).not.toBeNull()
        const shared = screen.getByRole('link', { name: 'Team todo, team view' })
        expect(shared).toHaveAttribute('href', '/views/sv-team')
    })

    it('says there are none yet', async () => {
        await open('/tickets', [])

        expect(await screen.findByText('No saved views yet')).toBeInTheDocument()
    })
})

describe('opening a view', () => {
    it('goes to the list with the saved setup in the address and applied', async () => {
        const history = await open('/views/sv-team', [TEAMS])

        await screen.findAllByText(/Team todo/)
        await vi.waitFor(() => expect(history.get()).toContain('view=sv-team'))
        const params = new URLSearchParams(history.get().split('?')[1])
        expect(history.get().startsWith('/tickets?')).toBe(true)
        expect(JSON.parse(params.get('filter')!)).toEqual(TODO)
        expect(params.get('group')).toBe('epic')
        await screen.findByRole('region', { name: 'No epic' })
        expect(titles()).toEqual([expect.stringContaining('Pay by card'), expect.stringContaining('Refund')])
        expect(screen.queryByText(/has changed/)).not.toBeInTheDocument()
    })

    it('goes to the board with only its filter', async () => {
        const history = await open('/views/sv-board', [BOARD_VIEW])

        await screen.findByRole('heading', { name: 'Launch' })
        expect(history.get().startsWith('/boards/b-1?')).toBe(true)
        expect(history.get()).toContain('view=sv-board')
        const todo = screen.getByRole('region', { name: 'To Do' })
        expect(within(todo).getAllByRole('listitem')).toHaveLength(2)
        expect(within(screen.getByRole('region', { name: 'In Progress' })).queryAllByRole('listitem')).toHaveLength(0)
        expect(screen.getByText('Saved view:', { exact: false })).toBeInTheDocument()
    })

    it('says so for a view this account cannot see', async () => {
        await open('/views/sv-nope', [TEAMS])

        expect(await screen.findByRole('heading', { name: 'View not found' })).toBeInTheDocument()
    })
})

// Nothing is announced when somebody else makes or deletes a view (LFW-71).
describe('a view somebody else changed', () => {
    it('says View not found when a teammate has deleted it, though this device still holds it', async () => {
        const views = [TEAMS]
        const history = await open('/tickets', views, {
            'GET /api/v1/saved-views/sv-team': () => problem(404, 'saved_view_not_found'),
        })
        const user = userEvent.setup()
        const link = await screen.findByRole('link', { name: 'Team todo, team view' })
        await vi.waitFor(() => expect(sync.hydrated).toBe(true))
        views.pop()

        await user.click(link)

        expect(await screen.findByRole('heading', { name: 'View not found' })).toBeInTheDocument()
        expect(screen.getByRole('link', { name: 'Back to views' })).toBeInTheDocument()
        expect(history.get()).toBe('/views/sv-team')
        await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Team todo, team view' })).not.toBeInTheDocument())
    })

    it('opens a view a teammate has just made from its address, and lists it', async () => {
        const views: unknown[] = []
        const history = await open('/tickets', views, { 'GET /api/v1/saved-views/sv-team': () => ok(TEAMS) })
        await screen.findByText('No saved views yet')
        await vi.waitFor(() => expect(sync.hydrated).toBe(true))
        views.push(TEAMS)

        history.set({ value: '/views/sv-team' })

        await vi.waitFor(() => expect(history.get()).toContain('view=sv-team'))
        expect(await screen.findByRole('link', { name: 'Team todo, team view' })).toBeInTheDocument()
    })

    it('opens this device\'s copy when the server cannot be asked', async () => {
        const history = await open('/views/sv-team', [TEAMS], {
            'GET /api/v1/saved-views/sv-team': () => problem(503, 'service_unavailable'),
        })

        await vi.waitFor(() => expect(history.get()).toContain('view=sv-team'))
    })
})

// The device has been here before, so its projects are on disk, but the server's list of
// views is still on its way (LFW-104).
describe('a link to a view made since the last visit', () => {
    async function openAgain(answer: () => Response) {
        await open('/tickets', [])
        await vi.waitFor(() => expect(sync.hydrated).toBe(true))
        cleanup()
        disconnect()
        await stopSync()
        disconnect = connectSyncToSession()

        const listed = deferred()
        const asked = vi.fn(answer)
        const history = await open('/views/sv-team', [], {
            'POST /api/v1/saved-views/list': () => listed.promise,
            'GET /api/v1/saved-views/sv-team': asked,
        })
        await vi.waitFor(() => expect(asked).toHaveBeenCalled())
        return { history, listed }
    }
    const notFound = () => screen.queryByRole('heading', { name: 'View not found' })

    it('opens it from the server\'s own answer, before the list is in', async () => {
        const { history } = await openAgain(() => ok(TEAMS))

        await vi.waitFor(() => expect(history.get()).toContain('view=sv-team'))
        expect(sync.hydrated).toBe(false)
    })

    it('says View not found as soon as the server says so, before the list is in', async () => {
        await openAgain(() => problem(404, 'saved_view_not_found'))

        await vi.waitFor(() => expect(notFound()).toBeInTheDocument())
        expect(sync.hydrated).toBe(false)
    })

    it('goes on loading when the server did not say, and opens it once the list has it', async () => {
        const { history, listed } = await openAgain(() => problem(503, 'service_unavailable'))

        await new Promise((resolve) => setTimeout(resolve, 100))
        expect(notFound()).not.toBeInTheDocument()
        expect(screen.getByText('Opening view…')).toBeInTheDocument()

        listed.resolve(page([TEAMS]))
        await vi.waitFor(() => expect(history.get()).toContain('view=sv-team'))
    })

    it('says View not found when the server did not say and the list does not have it', async () => {
        const { listed } = await openAgain(() => problem(503, 'service_unavailable'))

        listed.resolve(page([]))

        await vi.waitFor(() => expect(notFound()).toBeInTheDocument())
    })
})

describe('a changed view', () => {
    it('shows as changed, and Revert puts the saved setup back', async () => {
        const history = await open('/views/sv-team', [TEAMS])
        const user = userEvent.setup()
        await screen.findByRole('region', { name: 'No epic' })

        await user.selectOptions(screen.getByLabelText('Group by'), 'Status')

        expect(await screen.findByText(/“Team todo” has changed/)).toBeInTheDocument()
        expect(new URLSearchParams(history.get().split('?')[1]).get('view')).toBe('sv-team')

        await user.click(screen.getByRole('button', { name: 'Revert' }))

        await screen.findByRole('region', { name: 'No epic' })
        expect(screen.queryByText(/has changed/)).not.toBeInTheDocument()
    })

    it('Revert on the project’s own page stays on that page (LFW-61)', async () => {
        const history = await open('/projects/p-1?group=status&view=sv-team', [TEAMS])
        const user = userEvent.setup()

        await user.click(await screen.findByRole('button', { name: 'Revert' }))

        await screen.findByRole('region', { name: 'No epic' })
        const [path, query] = history.get().split('?')
        expect(path).toBe('/projects/p-1')
        const params = new URLSearchParams(query)
        expect(params.get('view')).toBe('sv-team')
        expect(params.get('group')).toBe('epic')
        expect(screen.queryByText(/has changed/)).not.toBeInTheDocument()
    })

    it('Save changes re-saves the setup to the same view', async () => {
        let body: unknown
        await open('/views/sv-mine', [MINE], {
            'PUT /api/v1/saved-views/sv-mine': async (request) => {
                body = await bodyOf(request)
                return ok({ ...MINE, config: (body as { config: unknown }).config })
            },
        })
        const user = userEvent.setup()
        await screen.findByRole('region', { name: 'No epic' })

        await user.selectOptions(screen.getByLabelText('Group by'), 'Status')
        await user.click(await screen.findByRole('button', { name: 'Save changes' }))

        await vi.waitFor(() => expect(body).toEqual({ name: 'My todo', is_shared: false, config: { filter: TODO, group: 'status' } }))
        await vi.waitFor(() => expect(screen.queryByText(/has changed/)).not.toBeInTheDocument())
    })

    it('Save changes says the view is saved, each time, and keeps the focus on the view\'s name (LFW-107)', async () => {
        await open('/views/sv-mine', [MINE], {
            'PUT /api/v1/saved-views/sv-mine': async (request) =>
                ok({ ...MINE, config: ((await bodyOf(request)) as { config: unknown }).config }),
        })
        const user = userEvent.setup()
        await screen.findByRole('region', { name: 'No epic' })
        const region = document.querySelector('.saved-view-bar > [aria-live="polite"]')!
        expect(region).toHaveTextContent('')
        const said: string[] = []
        const watcher = new MutationObserver(() => said.push(region.textContent ?? ''))
        watcher.observe(region, { childList: true, characterData: true, subtree: true })

        for (const [group, times] of [['Assignee', 1], ['Status', 2]] as const) {
            await user.selectOptions(screen.getByLabelText('Group by'), group)
            const button = await screen.findByRole('button', { name: 'Save changes' })
            button.focus()
            await user.keyboard('{Enter}')

            await vi.waitFor(() => expect(said.filter((text) => text === 'View saved.')).toHaveLength(times))
            expect(screen.queryByText(/has changed/)).not.toBeInTheDocument()
            expect(document.activeElement).toHaveTextContent('Saved view: My todo (private)')
            expect(document.activeElement).toHaveClass('saved-view-bar__name')
        }
        watcher.disconnect()
    })

    it('offers no Save changes on a view that is someone else\'s', async () => {
        await open('/views/sv-team', [TEAMS])
        const user = userEvent.setup()
        await screen.findByRole('region', { name: 'No epic' })

        await user.selectOptions(screen.getByLabelText('Group by'), 'Status')

        await screen.findByText(/has changed/)
        expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Revert' })).toBeInTheDocument()
    })
})

describe('saving a view', () => {
    it('names it, makes it the team\'s, and sends the list setup', async () => {
        let body: unknown
        const history = await open(`/tickets?${new URLSearchParams({ filter: JSON.stringify(TODO), sort: 'title' })}`, [], {
            'POST /api/v1/saved-views': async (request) => {
                body = await bodyOf(request)
                return ok(view({ id: 'sv-new', name: 'Fresh', config: (body as { config: unknown }).config }))
            },
        })
        const user = userEvent.setup()
        await screen.findByRole('region', { name: 'To Do' })

        await user.click(screen.getByRole('button', { name: 'Save view' }))
        const dialog = await screen.findByRole('dialog', { name: 'Save list view' })
        await user.type(within(dialog).getByLabelText('Name'), 'Fresh')
        await user.click(within(dialog).getByLabelText('The team'))
        await user.click(within(dialog).getByRole('button', { name: 'Save view' }))

        await vi.waitFor(() =>
            expect(body).toEqual({
                team_id: 'team-1',
                // The list showed the whole team (LFW-3: a team picked, no project), so the
                // view is the team's, not one project's: no project_id is sent.
                layout: 'list',
                name: 'Fresh',
                is_shared: true,
                config: { filter: TODO, group: 'status', sort: [{ field: 'title', desc: false }] },
            }),
        )
        expect(new URLSearchParams(history.get().split('?')[1]).get('view')).toBeTruthy()
        expect(await screen.findByRole('link', { name: 'Fresh, team view' })).toBeInTheDocument()
        expect(screen.queryByText(/has changed/)).not.toBeInTheDocument()
    })

    it('says the view is saved, and gives the focus back to Save view (LFW-107)', async () => {
        await open('/tickets', [], {
            'POST /api/v1/saved-views': () => ok(view({ id: 'sv-new', name: 'Fresh', is_shared: false })),
        })
        const user = userEvent.setup()
        await screen.findByRole('region', { name: 'To Do' })

        await user.click(screen.getByRole('button', { name: 'Save view' }))
        const dialog = await screen.findByRole('dialog', { name: 'Save list view' })
        await user.type(within(dialog).getByLabelText('Name'), 'Fresh{Enter}')

        expect((await screen.findByText('View saved.')).closest('[aria-live="polite"]')).not.toBeNull()
        expect(screen.getByRole('button', { name: 'Save view' })).toHaveFocus()
    })

    it('is private unless the team is chosen, and refuses a blank name', async () => {
        let body: Record<string, unknown> = {}
        await open('/tickets', [], {
            'POST /api/v1/saved-views': async (request) => {
                body = await bodyOf(request)
                return ok(view({ id: 'sv-new', name: 'Mine', is_shared: false }))
            },
        })
        const user = userEvent.setup()
        await screen.findByRole('region', { name: 'To Do' })

        await user.click(screen.getByRole('button', { name: 'Save view' }))
        const dialog = await screen.findByRole('dialog', { name: 'Save list view' })
        await user.click(within(dialog).getByRole('button', { name: 'Save view' }))
        expect(await within(dialog).findByText('Give the view a name.')).toBeInTheDocument()
        expect(body).toEqual({})

        await user.type(within(dialog).getByLabelText('Name'), '  Mine  ')
        await user.click(within(dialog).getByRole('button', { name: 'Save view' }))

        await vi.waitFor(() => expect(body).toMatchObject({ name: 'Mine', is_shared: false }))
    })

    it('saves a filtered board, with its board and only the filter', async () => {
        let body: unknown
        await open('/boards/b-1', [], {
            'POST /api/v1/saved-views': async (request) => {
                body = await bodyOf(request)
                return ok(view({ id: 'sv-new', name: 'Todo board', layout: 'board', board_id: 'b-1' }))
            },
        })
        const user = userEvent.setup()
        await screen.findByRole('heading', { name: 'Launch' })

        await user.click(screen.getByText(/^Filter/))
        const panel = await screen.findByRole('dialog', { name: 'Filter' })
        await user.click(await within(panel).findByRole('checkbox', { name: 'To Do' }))
        expect(within(screen.getByRole('region', { name: 'In Progress' })).queryAllByRole('listitem')).toHaveLength(0)

        await user.click(screen.getByRole('button', { name: 'Save view' }))
        const dialog = await screen.findByRole('dialog', { name: 'Save board view' })
        await user.type(within(dialog).getByLabelText('Name'), 'Todo board')
        await user.click(within(dialog).getByLabelText('The team'))
        await user.click(within(dialog).getByRole('button', { name: 'Save view' }))

        await vi.waitFor(() =>
            expect(body).toEqual({
                team_id: 'team-1',
                project_id: 'p-1',
                board_id: 'b-1',
                layout: 'board',
                name: 'Todo board',
                is_shared: true,
                config: { filter: TODO },
            }),
        )
    })
})

describe('the Views page (LAM-165)', () => {
    it('shows each view as a bar: its name, then visibility, owner and when it changed as chips (LAM-201)', async () => {
        await open('/views', [MINE, TEAMS, view({ id: 'sv-orphan', name: 'Team own', owner_account_id: null })])

        const list = await screen.findByRole('list', { name: 'All views' })
        const mine = within(within(list).getByRole('link', { name: 'My todo' }).closest('li')!)
        expect(mine.getByText('Private').closest('.chip')!.querySelector('svg path')).toHaveAttribute('d', ICON_PATHS.key)
        expect(mine.getByText('You')).toBeInTheDocument()
        expect(mine.getByRole('time')).toBeInTheDocument()
        const own = within(within(list).getByRole('link', { name: 'Team own' }).closest('li')!)
        expect(own.getAllByText('Team')).toHaveLength(2)
        expect(own.getAllByText('Team')[0]!.closest('.chip')!.querySelector('svg')).toBeNull()
    })

    it('says what saved views are and how to make one when there are none', async () => {
        await open('/views', [])

        expect(await screen.findByRole('heading', { name: 'No saved views yet', level: 2 })).toBeInTheDocument()
        expect(screen.getByText(/choose “Save view”/)).toBeInTheDocument()
        expect(screen.getByRole('link', { name: 'Go to tickets' })).toHaveAttribute('href', '/tickets')
        expect(screen.queryByRole('list', { name: 'All views' })).not.toBeInTheDocument()
    })
})

describe('the Views page', () => {
    it('says which team’s view a Delete button deletes (LFW-112)', async () => {
        await open('/views?team=all', [
            view({ id: 'sv-a', name: 'All tickets', owner_account_id: null }),
            view({ id: 'sv-b', name: 'All tickets', owner_account_id: null, team_id: 'team-2' }),
        ], { 'POST /api/v1/teams/list': () => page([TEAM, { ...TEAM, id: 'team-2', name: 'Garden', statuses: [] }]) })

        expect(await screen.findByRole('button', { name: 'Delete All tickets (Core)' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Delete All tickets (Garden)' })).toBeInTheDocument()
    })

    it('lists the views and deletes one after asking', async () => {
        let deleted = false
        await open('/views', [MINE, TEAMS], {
            'DELETE /api/v1/saved-views/sv-mine': () => {
                deleted = true
                return new Response(null, { status: 204 })
            },
        })
        const user = userEvent.setup()

        await user.click(await screen.findByRole('button', { name: 'Delete My todo (Core)' }))
        // Someone else's shared view can be opened but not deleted.
        expect(screen.queryByRole('button', { name: /^Delete Team todo/ })).not.toBeInTheDocument()

        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete view' }))

        await vi.waitFor(() => expect(deleted).toBe(true))
        await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Delete My todo (Core)' })).not.toBeInTheDocument())
    })
})
