import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, sync, wipeLocalData } from '@/sync'
import { DB_NAME, openSyncDb } from '@/sync/db'
import { BOARD, listRoutes, page, PROJECT, TEAM, ticket } from '@/sync/testing/harness'
import { openApp, type Routes } from '@/testing/app'
import { bodyOf, ok, problem } from '@/testing/fetch'

import { clearJoined } from './joined'

// Teams by invite code (ADR 0009) through the real route tree, store and engine, with only
// fetch stubbed: the no-team screen, joining, the sidebar's dialog and the code on team settings.

let disconnect = () => {}

beforeEach(() => {
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    disconnect()
    clearJoined()
    await wipeLocalData()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

const TICKETS = [ticket({ id: 't-1', title: 'Write the outbox', number: 7 })]

/** No team until `state.joined`; then Core, its project and its ticket. */
function teamlessRoutes(state: { joined: boolean }, join: Routes[string] = () => ok(TEAM)): Routes {
    return {
        ...listRoutes(TICKETS, [], [BOARD]),
        'POST /api/v1/teams/list': () => page(state.joined ? [{ ...TEAM, my_role: 'member' }] : []),
        'POST /api/v1/projects/list': () => page(state.joined ? [PROJECT] : []),
        'POST /api/v1/tickets/list': () => page(state.joined ? TICKETS : []),
        'POST /api/v1/boards/list': () => page(state.joined ? [BOARD] : []),
        'POST /api/v1/teams/join': async (request) => {
            const answer = await join(request)
            if (answer.ok) state.joined = true
            return answer
        },
    }
}

const nav = () => within(screen.getByRole('complementary'))

describe('an account in no team', () => {
    it.each(['/', '/tickets/t-1', '/boards/b-1', '/documents', '/documents/d-1', '/epics', '/views', '/reviews', '/teams/team-1/settings', '/projects/p-1'])(
        'sees the no-team screen at %s, with a way to join or create',
        async (url) => {
            await openApp(url, teamlessRoutes({ joined: false }))
            expect(await screen.findByRole('heading', { name: 'Join a team' })).toBeInTheDocument()
            expect(screen.getByLabelText('Invite code')).toBeInTheDocument()
            expect(screen.getByRole('button', { name: 'Join team' })).toBeDisabled()
            expect(screen.getByRole('button', { name: 'Create a team' })).toBeInTheDocument()
            expect(document.title).toBe('Join a team · LaminarFlow')
            // The sidebar: one way back here and "New team"; no team switcher, projects or views.
            expect(nav().getByRole('link', { name: 'Join a team' })).toHaveAttribute('href', '/')
            expect(nav().getByRole('button', { name: 'New team' })).toBeInTheDocument()
            expect(nav().queryByRole('combobox', { name: 'Team' })).toBeNull()
            expect(nav().queryByText('Projects')).toBeNull()
            expect(nav().queryByRole('link', { name: 'Epics' })).toBeNull()
        },
    )

    it('can make a team from the sidebar, then is asked for its first project', async () => {
        const state = { joined: false }
        await openApp('/documents', {
            ...teamlessRoutes(state),
            'POST /api/v1/projects/list': () => page([]),
            'POST /api/v1/teams': async (request) => {
                expect(await bodyOf(request)).toMatchObject({ workspace_id: 'ws-1', name: 'Mine' })
                state.joined = true
                return ok(TEAM)
            },
        })
        const user = userEvent.setup()
        await user.click(await nav().findByRole('button', { name: 'New team' }))
        const dialog = await screen.findByRole('dialog', { name: 'New team' })
        await user.type(within(dialog).getByLabelText('Name'), 'Mine{Enter}')
        expect(await screen.findByRole('heading', { name: 'Set up your first team and project' })).toBeInTheDocument()
        expect(screen.getByText('Team: Core')).toBeInTheDocument()
    })

    it('still has its own settings', async () => {
        await openApp('/settings', teamlessRoutes({ joined: false }))
        expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument()
        expect(screen.queryByRole('heading', { name: 'Join a team' })).toBeNull()
    })

    it('joins with a pasted code, then shows the team, its tickets with their ids, and says so', async () => {
        const sent: unknown[] = []
        const state = { joined: false }
        await openApp(
            '/',
            teamlessRoutes(state, async (request) => {
                sent.push(await bodyOf(request))
                return ok({ ...TEAM, my_role: 'member' })
            }),
        )
        const user = userEvent.setup()
        await user.click(await screen.findByLabelText('Invite code'))
        await user.paste(' abcde fghjk ')
        await user.click(screen.getByRole('button', { name: 'Join team' }))

        const row = await screen.findByRole('link', { name: 'Write the outbox' })
        expect(row.closest('li')?.querySelector('[data-ticket-id]')).toHaveTextContent('LAU-7')
        expect(sent).toEqual([{ code: 'ABCDEFGHJK' }])
        expect(await screen.findByText('Joined Core')).toBeInTheDocument()
        expect(nav().getByRole('combobox', { name: 'Team' })).toHaveDisplayValue('Core')
        expect(screen.queryByRole('heading', { name: 'Join a team' })).toBeNull()
    })

    it('says plainly when the code is wrong, throttled or not a code at all', async () => {
        let answer: () => Response = () => problem(404, 'invite_code_not_found')
        const state = { joined: false }
        const routes = teamlessRoutes(state, () => answer())
        let joins = 0
        const join = routes['POST /api/v1/teams/join']
        routes['POST /api/v1/teams/join'] = (request) => {
            joins += 1
            return join(request)
        }
        await openApp('/', routes)
        const user = userEvent.setup()
        const field = await screen.findByLabelText('Invite code')

        // Not the shape of a code: said here, and the server's limit of wrong tries is not spent.
        await user.type(field, 'ABCDE')
        await user.click(screen.getByRole('button', { name: 'Join team' }))
        expect(field).toHaveAccessibleDescription('Invite codes are 10 letters and numbers, like ABCDE-FGHJK.')
        expect(joins).toBe(0)

        await user.clear(field)
        await user.type(field, 'ABCDE-FGHJK')
        expect(field).not.toHaveAttribute('aria-invalid', 'true')
        await user.click(screen.getByRole('button', { name: 'Join team' }))
        await waitFor(() => expect(field).toHaveAccessibleDescription('No team has that code. Check it and try again.'))

        answer = () => {
            const response = problem(429, 'invite_code_throttled')
            response.headers.set('Retry-After', '330')
            return response
        }
        await user.click(screen.getByRole('button', { name: 'Join team' }))
        await waitFor(() => expect(field).toHaveAccessibleDescription('Too many wrong codes. Try again in 6 minutes.'))
        expect(joins).toBe(2)
        expect(screen.getByRole('heading', { name: 'Join a team' })).toBeInTheDocument()
    })

    it('says joining needs a connection, and sends nothing, while offline', async () => {
        const state = { joined: false }
        const routes = teamlessRoutes(state)
        let joins = 0
        routes['POST /api/v1/teams/join'] = () => {
            joins += 1
            return ok(TEAM)
        }
        await openApp('/', routes)
        const user = userEvent.setup()
        const field = await screen.findByLabelText('Invite code')
        await waitFor(() => expect(sync.hydrated).toBe(true))
        vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

        await user.type(field, 'ABCDE-FGHJK')
        await user.click(screen.getByRole('button', { name: 'Join team' }))
        await waitFor(() => expect(field).toHaveAccessibleDescription("Joining a team needs a connection. Try again when you're online."))
        expect(joins).toBe(0)
        expect(field).toHaveValue('ABCDE-FGHJK')
    })
})

describe('joining another team from the sidebar', () => {
    it('opens a dialog beside "New team"; a team already joined is said and switched to', async () => {
        await openApp('/epics', { ...listRoutes(TICKETS, [], [BOARD]), 'POST /api/v1/teams/join': () => ok(TEAM) })
        const user = userEvent.setup()
        const button = await nav().findByRole('button', { name: 'Join a team' })
        const create = nav().getByRole('list', { name: 'Create' })
        expect(within(create).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toContain('New team')

        await user.click(button)
        const dialog = await screen.findByRole('dialog', { name: 'Join a team' })
        expect(dialog).toHaveAccessibleDescription('Enter the invite code a team owner or admin gave you.')
        await user.type(within(dialog).getByLabelText('Invite code'), 'abcdefghjk')
        await user.click(within(dialog).getByRole('button', { name: 'Join team' }))

        expect(await screen.findByText("You're already in Core")).toBeInTheDocument()
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(await screen.findByRole('link', { name: 'Write the outbox' })).toBeInTheDocument()
    })

    it('keeps the dialog open with the reason when the code is wrong', async () => {
        await openApp('/', { ...listRoutes(TICKETS), 'POST /api/v1/teams/join': () => problem(404, 'invite_code_not_found') })
        const user = userEvent.setup()
        await user.click(await nav().findByRole('button', { name: 'Join a team' }))
        const dialog = await screen.findByRole('dialog', { name: 'Join a team' })
        const field = within(dialog).getByLabelText('Invite code')
        await user.type(field, 'ABCDE-FGHJK{Enter}')
        await waitFor(() => expect(field).toHaveAccessibleDescription('No team has that code. Check it and try again.'))
        expect(screen.getByRole('dialog', { name: 'Join a team' })).toBeInTheDocument()
    })
})

describe('the invite code on team settings', () => {
    const CODE = 'ABCDE-FGHJK'

    it('shows an owner the code, copies it, and replaces it after a confirm that says what happens', async () => {
        let reads = 0
        let replaces = 0
        await openApp('/teams/team-1/settings', {
            ...listRoutes(TICKETS),
            'GET /api/v1/teams/team-1/invite-code': () => {
                reads += 1
                return ok({ team_id: 'team-1', code: CODE })
            },
            'POST /api/v1/teams/team-1/invite-code/replace': () => {
                replaces += 1
                return ok({ team_id: 'team-1', code: 'MNPQR-STUVW' })
            },
        })
        const user = userEvent.setup()
        const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()

        const section = await screen.findByRole('region', { name: 'Invite code' })
        expect(await within(section).findByText(CODE)).toHaveClass('invite-code__code')
        await user.click(within(section).getByRole('button', { name: 'Copy code' }))
        expect(writeText).toHaveBeenCalledWith(CODE)
        expect(within(section).getByText('Invite code copied to clipboard.')).toBeInTheDocument()

        await user.click(within(section).getByRole('button', { name: 'Replace code' }))
        const confirm = screen.getByRole('dialog', { name: 'Replace the invite code?' })
        expect(confirm).toHaveAccessibleDescription('The current code stops working at once. Nobody already in the team is removed.')
        await user.click(within(confirm).getByRole('button', { name: 'Cancel' }))
        expect(replaces).toBe(0)

        await user.click(within(section).getByRole('button', { name: 'Replace code' }))
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Replace code' }))
        expect(await within(section).findByText('MNPQR-STUVW')).toBeInTheDocument()
        expect(within(section).getByText('Code replaced. The old one no longer works.')).toBeInTheDocument()
        expect(replaces).toBe(1)
        expect(reads).toBe(1)

        // Never written to the local database.
        const db = await openSyncDb(DB_NAME)
        try {
            const stored = JSON.stringify(await db.snapshot())
            expect(stored).not.toContain('FGHJK')
            expect(stored).not.toContain('STUVW')
        } finally {
            db.close()
        }
    })

    it('shows a plain member no section, and does not ask for the code', async () => {
        let reads = 0
        await openApp('/teams/team-1/settings', {
            ...listRoutes(TICKETS),
            'POST /api/v1/teams/list': () => page([{ ...TEAM, my_role: 'member' }]),
            'GET /api/v1/teams/team-1/invite-code': () => {
                reads += 1
                return problem(403, 'not_team_admin')
            },
        })
        expect(await screen.findByRole('heading', { name: 'Team settings' })).toBeInTheDocument()
        await screen.findByRole('heading', { name: 'Board columns and statuses' })
        expect(screen.queryByRole('region', { name: 'Invite code' })).toBeNull()
        expect(reads).toBe(0)
    })

    const unknownRole = (answer: () => Response) =>
        openApp('/teams/team-1/settings', {
            ...listRoutes(TICKETS),
            'POST /api/v1/teams/list': () => page([{ ...TEAM, my_role: null }]),
            'GET /api/v1/teams/team-1/invite-code': answer,
        })

    it('asks the server when the role is not known yet, and draws nothing when it refuses', async () => {
        let reads = 0
        await unknownRole(() => {
            reads += 1
            return problem(403, 'not_team_admin')
        })
        await screen.findByRole('heading', { name: 'Board columns and statuses' })
        await waitFor(() => expect(reads).toBe(1))
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(screen.queryByRole('region', { name: 'Invite code' })).toBeNull()
        expect(screen.queryByText('Loading the invite code…')).toBeNull()
    })

    it('shows the section when the role is not known yet and the server hands over the code', async () => {
        await unknownRole(() => ok({ team_id: 'team-1', code: CODE }))
        const section = await screen.findByRole('region', { name: 'Invite code' })
        expect(within(section).getByText(CODE)).toBeInTheDocument()
    })

    it("says the code needs a connection when it can't be read, and tries again", async () => {
        let fail = true
        await openApp('/teams/team-1/settings', {
            ...listRoutes(TICKETS),
            'GET /api/v1/teams/team-1/invite-code': () => {
                if (fail) throw new TypeError('Failed to fetch')
                return ok({ team_id: 'team-1', code: CODE })
            },
        })
        const user = userEvent.setup()
        const section = await screen.findByRole('region', { name: 'Invite code' })
        expect(await within(section).findByRole('alert')).toHaveTextContent("The invite code needs a connection. Try again when you're online.")
        fail = false
        await user.click(within(section).getByRole('button', { name: 'Try again' }))
        expect(await within(section).findByText(CODE)).toBeInTheDocument()
    })
})

describe('making a first team whose name is taken', () => {
    it('says so at the team name, not as a server failure', async () => {
        const state = { joined: false }
        await openApp('/', {
            ...teamlessRoutes(state),
            'POST /api/v1/teams': () => problem(409, 'team_name_taken'),
        })
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Create a team' }))
        await user.click(screen.getByRole('button', { name: 'Create team and project' }))
        const team = screen.getByLabelText('Team name')
        await waitFor(() => expect(team).toHaveAccessibleDescription('A team with this name already exists. Choose another name.'))
        expect(screen.queryByRole('alert')).toBeNull()
    })
})
