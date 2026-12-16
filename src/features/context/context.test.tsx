import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { connectSyncToSession, sync, wipeLocalData } from '@/sync'
import { deferred, doc, listRoutes, ME, page, PROJECT, TEAM, ticket } from '@/sync/testing/harness'
import { openApp, startAnonymous, type Routes } from '@/testing/app'
import { bodyOf, ok } from '@/testing/fetch'
import { pickProject } from '@/testing/pickers'

// LFW-3 through the real route tree, store and engine, with two teams that each have
// projects, documents and tickets. Only `fetch` is stubbed.

const stamp = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
const FIELD = {
    ...TEAM,
    id: 'team-2',
    name: 'Field',
    statuses: [
        { id: 'f-todo', name: 'To Do', color: '#94a3b8', position: 1, category: 'not_started' },
        { id: 'f-doing', name: 'In Progress', color: '#3b82f6', position: 2, category: 'in_progress' },
    ],
}
const OPS = { ...PROJECT, id: 'p-3', name: 'Ops', key: 'OPS' }
const SURVEY = { ...PROJECT, id: 'p-2', team_id: 'team-2', name: 'Survey', key: 'SUR' }

const TICKETS = [
    ticket({ id: 't-1', title: 'Launch task', project_id: 'p-1', status_id: 's-todo' }),
    ticket({ id: 't-3', title: 'Ops task', project_id: 'p-3', status_id: 's-doing' }),
    ticket({ id: 't-2', title: 'Survey task', project_id: 'p-2', status_id: 'f-todo' }),
]
const DOCS = [
    doc({ id: 'd-core', title: 'Core notes', team_id: 'team-1', project_id: null, updated_at: '2025-12-31T00:00:05Z' }),
    doc({ id: 'd-launch', title: 'Launch spec', project_id: 'p-1', updated_at: '2025-12-31T00:00:04Z' }),
    doc({ id: 'd-survey', title: 'Survey plan', project_id: 'p-2', updated_at: '2025-12-31T00:00:03Z' }),
    doc({ id: 'd-field', title: 'Field notes', team_id: 'team-2', project_id: null, updated_at: '2025-12-31T00:00:02Z' }),
    doc({ id: 'd-loose', title: 'Loose page', team_id: null, project_id: null, updated_at: '2025-12-31T00:00:01Z' }),
]
const EPICS = [
    { id: 'e-1', project_id: 'p-1', name: 'Checkout', description: '', ...stamp },
    { id: 'e-2', project_id: 'p-2', name: 'Interviews', description: '', ...stamp },
]
const VIEWS = [
    { id: 'sv-core', team_id: 'team-1', project_id: null, board_id: null, layout: 'list', name: 'Core view', is_shared: true, owner_account_id: null, config: {}, ...stamp },
    { id: 'sv-field', team_id: 'team-2', project_id: null, board_id: null, layout: 'list', name: 'Field view', is_shared: true, owner_account_id: null, config: {}, ...stamp },
]

function twoTeams(extra: Routes = {}): Routes {
    return {
        ...listRoutes(TICKETS, DOCS, [], { epics: EPICS, savedViews: VIEWS }),
        'POST /api/v1/teams/list': () => page([TEAM, FIELD]),
        'POST /api/v1/projects/list': () => page([PROJECT, OPS, SURVEY]),
        ...extra,
    }
}

/** What an earlier visit left in this browser: the account's remembered pick. */
const remember = (team: string, project: string | null = null) =>
    localStorage.setItem(`lf-pick-${ME}`, JSON.stringify({ team, project }))

const links = (name: string) =>
    within(screen.getByRole('list', { name })).getAllByRole('listitem').map((item) => item.querySelector('a')?.textContent)

let disconnect = () => {}

beforeEach(async () => {
    localStorage.clear()
    sessionStorage.clear()
    await startAnonymous()
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    disconnect()
    await wipeLocalData()
    localStorage.clear()
    sessionStorage.clear()
})

describe('the team picker (LFW-3)', () => {
    it('offers All teams first to an account in two teams', async () => {
        remember('team-1')
        await openApp('/documents', twoTeams())
        const picker = await screen.findByRole('combobox', { name: 'Team' })
        await waitFor(() => expect(picker).toHaveValue('team-1'))
        expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['All teams', 'Core', 'Field'])
    })

    it('with a team picked, Documents shows its own and its projects’ documents', async () => {
        remember('team-1')
        const history = await openApp('/documents', twoTeams())
        await screen.findByRole('link', { name: 'Core notes' })
        await waitFor(() => expect(history.get()).toBe('/documents?team=team-1'))
        expect(links('Documents')).toEqual(['Core notes', 'Launch spec'])
    })

    it('changing the team from the sidebar keeps the page, rewrites its address and is remembered', async () => {
        remember('team-1')
        const history = await openApp('/documents', twoTeams())
        await screen.findByRole('link', { name: 'Core notes' })
        await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: 'Team' }), 'Field')
        await screen.findByRole('link', { name: 'Survey plan' })
        expect(history.get()).toBe('/documents?team=team-2')
        expect(links('Documents')).toEqual(['Survey plan', 'Field notes'])
        expect(sync.pick).toEqual({ team: 'team-2', project: null })
        expect(JSON.parse(localStorage.getItem(`lf-pick-${ME}`)!)).toEqual({ team: 'team-2', project: null })
    })

    it('All teams shows every document, those filed under no team included, and names each one’s team', async () => {
        remember('all')
        await openApp('/documents', twoTeams())
        await screen.findByRole('link', { name: 'Loose page' })
        expect(links('Documents')).toEqual(['Core notes', 'Launch spec', 'Survey plan', 'Field notes', 'Loose page'])
        const survey = screen.getByRole('link', { name: 'Survey plan' }).closest('li')!
        expect(within(survey).getByText('Field')).toBeInTheDocument()
    })

    it('All teams groups the sidebar’s projects and views under each team', async () => {
        remember('all')
        await openApp('/tickets', twoTeams())
        await screen.findByRole('link', { name: /Survey task/ })
        expect(links('Core')).toEqual(['Launch', 'Ops'])
        expect(links('Field')).toEqual(['Survey'])
        expect(links('Saved views: Core')).toEqual(['Core view'])
        expect(links('Saved views: Field')).toEqual(['Field view'])
    })

    it('a team keeps its own projects only in the sidebar', async () => {
        remember('team-2')
        await openApp('/tickets', twoTeams())
        await screen.findByRole('link', { name: /Survey task/ })
        const nav = screen.getByRole('navigation', { name: 'Main' })
        expect(within(nav).getByRole('link', { name: 'Survey' })).toBeInTheDocument()
        expect(within(nav).queryByRole('link', { name: 'Launch' })).not.toBeInTheDocument()
        expect(within(nav).getByRole('link', { name: 'Field view, team view' })).toBeInTheDocument()
        expect(within(nav).queryByRole('link', { name: 'Core view, team view' })).not.toBeInTheDocument()
    })
})

describe('the pick and the address (LFW-3)', () => {
    it('fills in a list page that names no team, from the pick, without adding a Back step', async () => {
        remember('team-2')
        const history = await openApp('/epics', twoTeams())
        await screen.findByRole('link', { name: 'Interviews' })
        await waitFor(() => expect(history.get()).toBe('/epics?team=team-2'))
        expect(screen.queryByRole('link', { name: 'Checkout' })).not.toBeInTheDocument()
        // Replaced, not pushed: Back has nowhere to go.
        history.back()
        expect(history.get()).toBe('/epics?team=team-2')
    })

    it('lets an explicit address win, and makes it the pick', async () => {
        remember('team-2')
        const history = await openApp('/tickets?team=team-1', twoTeams())
        await screen.findByRole('link', { name: /Launch task/ })
        expect(screen.queryByRole('link', { name: /Survey task/ })).not.toBeInTheDocument()
        expect(history.get()).toBe('/tickets?team=team-1')
        await waitFor(() => expect(sync.pick).toEqual({ team: 'team-1', project: null }))
    })

    it('does not fight the page’s own filter: a project picked on the page stays, and carries to the next page', async () => {
        remember('team-1')
        const history = await openApp('/tickets', twoTeams())
        await screen.findByRole('link', { name: /Ops task/ })
        // The picker opens on the picked team's projects.
        await pickProject(userEvent.setup(), 'Project', 'Launch')
        await waitFor(() => expect(screen.queryByRole('link', { name: /Ops task/ })).not.toBeInTheDocument())
        expect(history.get()).toBe('/tickets?team=team-1&project=p-1')
        expect(sync.pick).toEqual({ team: 'team-1', project: 'p-1' })

        history.set({ value: '/documents' })
        await waitFor(() => expect(history.get()).toBe('/documents?team=team-1&project=p-1'))
        expect(await screen.findByRole('link', { name: 'Launch spec' })).toBeInTheDocument()
    })

    it('opening a project makes it the pick', async () => {
        remember('team-2')
        const history = await openApp('/projects/p-3', twoTeams())
        await screen.findByRole('link', { name: /Ops task/ })
        await waitFor(() => expect(sync.pick).toEqual({ team: 'team-1', project: 'p-3' }))
        history.set({ value: '/epics' })
        await waitFor(() => expect(history.get()).toBe('/epics?team=team-1&project=p-3'))
    })

    it('puts right a pick naming a team the account is no longer in', async () => {
        remember('team-gone')
        const history = await openApp('/tickets', twoTeams())
        await screen.findByRole('link', { name: /Survey task/ })
        await waitFor(() => expect(history.get()).toBe('/tickets?team=all'))
        await waitFor(() => expect(sync.pick).toEqual({ team: 'all', project: null }))
    })

    it('puts right a shared link naming a project this account cannot see', async () => {
        const history = await openApp('/documents?team=team-1&project=p-elsewhere', twoTeams())
        await screen.findByRole('link', { name: 'Core notes' })
        await waitFor(() => expect(history.get()).toBe('/documents?team=team-1'))
    })
})

describe('All teams on the list pages (LFW-3)', () => {
    it('groups tickets by each team’s own statuses, named with the team', async () => {
        remember('all')
        await openApp('/tickets', twoTeams())
        await screen.findByRole('link', { name: /Survey task/ })
        const groups = screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))
        expect(groups).toEqual(['To Do · Core', 'In Progress · Core', 'To Do · Field'])
        expect(within(screen.getByRole('region', { name: 'To Do · Field' })).getByRole('link', { name: /Survey task/ })).toBeInTheDocument()
    })

    it('lists every team’s epics, each saying whose it is', async () => {
        remember('all')
        await openApp('/epics', twoTeams())
        const row = (await screen.findByRole('link', { name: 'Interviews' })).closest('li')!
        expect(within(row).getByText('Field › Survey')).toBeInTheDocument()
        expect(screen.getByRole('link', { name: 'Checkout' })).toBeInTheDocument()
    })

    it('Views lists every team’s views; a team, its own', async () => {
        remember('all')
        const history = await openApp('/views', twoTeams())
        const list = await screen.findByRole('list', { name: 'All views' })
        expect(within(list).getAllByRole('link').map((link) => link.textContent)).toEqual(['Core view', 'Field view'])
        history.set({ value: '/views?team=team-2' })
        await waitFor(() => expect(within(screen.getByRole('list', { name: 'All views' })).getAllByRole('link')).toHaveLength(1))
    })

    it('New ticket asks for its project, team first, and takes the statuses of the team chosen', async () => {
        remember('all')
        const created: Record<string, unknown>[] = []
        await openApp(
            '/tickets',
            twoTeams({
                'POST /api/v1/tickets': async (request) => {
                    const body = await bodyOf(request)
                    created.push(body)
                    return ok(ticket({ id: 't-new', ...body, version: 1 }))
                },
            }),
        )
        await screen.findByRole('link', { name: /Survey task/ })
        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'New ticket' }))
        const dialog = screen.getByRole('dialog', { name: 'New ticket' })
        expect(within(dialog).getByLabelText('Project')).toHaveTextContent('Choose a project')
        expect(within(dialog).getByRole('button', { name: 'Create ticket' })).toBeDisabled()

        await user.type(within(dialog).getByLabelText('Title'), 'Count the birds')
        await pickProject(user, within(dialog).getByLabelText('Project'), 'Field', 'Survey')
        expect(within(dialog).getByLabelText('Project')).toHaveTextContent('Field › Survey')
        expect(within(within(dialog).getByLabelText('Status')).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual([
            'f-todo',
            'f-doing',
            '',
        ])
        await user.click(within(dialog).getByRole('button', { name: 'Create ticket' }))
        await waitFor(() => expect(created).toHaveLength(1))
        expect(created[0]).toMatchObject({ project_id: 'p-2', status_id: 'f-todo', title: 'Count the birds' })
    })

    it('Edit statuses asks which team', async () => {
        remember('all')
        const history = await openApp('/tickets', twoTeams())
        await screen.findByRole('link', { name: /Survey task/ })
        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'Edit statuses' }))
        const dialog = screen.getByRole('dialog', { name: 'Edit statuses' })
        await pickProject(user, within(dialog).getByLabelText('Team'), 'Field')
        await user.click(within(dialog).getByRole('button', { name: 'Edit statuses' }))
        await waitFor(() => expect(history.get()).toBe('/teams/team-2/settings'))
    })

    it('a team picked prefills New ticket with its only project', async () => {
        remember('team-2')
        await openApp('/tickets', twoTeams())
        await screen.findByRole('link', { name: /Survey task/ })
        await userEvent.setup().click(screen.getByRole('button', { name: 'New ticket' }))
        const dialog = screen.getByRole('dialog', { name: 'New ticket' })
        expect(within(dialog).getByLabelText('Project')).toHaveTextContent('Field › Survey')
    })
})

describe('the project picker (LFW-3)', () => {
    it('opens on the picked team, goes back to the teams, and is driven by the keyboard', async () => {
        remember('team-1')
        await openApp('/epics', twoTeams())
        await screen.findByRole('link', { name: 'Checkout' })
        const user = userEvent.setup()
        await user.click(screen.getByLabelText('Project'))
        const panel = await screen.findByRole('dialog', { name: 'Project' })
        // On Core's projects, the current choice focused.
        expect(within(panel).getByText('Core')).toBeInTheDocument()
        await waitFor(() => expect(within(panel).getByRole('button', { name: 'All projects in Core' })).toHaveFocus())
        await user.keyboard('{ArrowDown}')
        expect(within(panel).getByRole('button', { name: 'Launch' })).toHaveFocus()
        await user.keyboard('{ArrowLeft}')
        await waitFor(() => expect(within(panel).getByRole('button', { name: 'Core, 2 projects' })).toHaveFocus())
        await user.keyboard('{ArrowDown}{Enter}')
        await waitFor(() => expect(within(panel).getByRole('button', { name: 'Survey' })).toBeInTheDocument())
        within(panel).getByRole('button', { name: 'Survey' }).focus()
        await user.keyboard('{Enter}')
        await screen.findByRole('link', { name: 'Interviews' })
        expect(screen.queryByRole('dialog', { name: 'Project' })).not.toBeInTheDocument()
    })
})

describe('one team (LFW-3)', () => {
    it('offers no All teams, and its project picker skips the team step', async () => {
        await openApp('/tickets', listRoutes(TICKETS.filter((t) => t.project_id === 'p-1')))
        const picker = await screen.findByRole('combobox', { name: 'Team' })
        expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Core'])
    })
})

describe('the project picker during the first load (LFW-3 follow-up)', () => {
    it('opened before the lists arrive, stays open and lands on the right level when they do', async () => {
        const gate = deferred()
        const base = listRoutes([], [doc({ id: 'd-a', title: 'In project', project_id: 'p-1' })])
        await openApp('/documents', {
            ...base,
            'POST /api/v1/teams/list': async () => {
                await gate.promise
                return page([TEAM])
            },
        })
        const user = userEvent.setup()
        const field = await screen.findByLabelText('Project')
        await user.click(field)
        // Said while there is nothing to list yet.
        expect(within(await screen.findByRole('dialog', { name: 'Project' })).getByRole('status')).toHaveTextContent('Loading teams…')

        gate.resolve(undefined as never)
        await screen.findByRole('link', { name: 'In project' })
        // Still open, and (one team) on that team's projects, the current one focused.
        const panel = screen.getByRole('dialog', { name: 'Project' })
        expect(await within(panel).findByRole('button', { name: 'Launch' })).toBeInTheDocument()
        await waitFor(() => expect(within(panel).getByRole('button', { name: 'All projects' })).toHaveFocus())
        await user.click(within(panel).getByRole('button', { name: 'Launch' }))
        await waitFor(() => expect(screen.getByLabelText('Project')).toHaveTextContent('Launch'))
    })

    it('with two teams, lands on the picked team once the lists arrive', async () => {
        remember('team-2')
        const gate = deferred()
        await openApp(
            '/documents',
            twoTeams({
                'POST /api/v1/teams/list': async () => {
                    await gate.promise
                    return page([TEAM, FIELD])
                },
            }),
        )
        const user = userEvent.setup()
        await user.click(await screen.findByLabelText('Project'))
        const panel = await screen.findByRole('dialog', { name: 'Project' })
        gate.resolve(undefined as never)
        expect(await within(panel).findByRole('button', { name: 'Survey' })).toBeInTheDocument()
        await waitFor(() => expect(within(panel).getByRole('button', { name: 'All projects in Field' })).toHaveFocus())
        expect(screen.getByRole('dialog', { name: 'Project' })).toBe(panel)
    })

    it('keeps what was set on the page during the first load, through the team filled into the address', async () => {
        const gate = deferred()
        const history = await openApp('/documents', {
            ...listRoutes([], [doc({ id: 'd-a', title: 'In project', project_id: 'p-1' })]),
            'POST /api/v1/teams/list': async () => {
                await gate.promise
                return page([TEAM])
            },
        })
        const user = userEvent.setup()
        await user.selectOptions(await screen.findByLabelText('Type'), 'aspect')
        gate.resolve(undefined as never)
        await waitFor(() => expect(history.get()).toBe('/documents?team=team-1'))
        expect(screen.getByLabelText('Type')).toHaveValue('aspect')
        expect(await screen.findByText('No documents match these filters')).toBeInTheDocument()
    })
})
