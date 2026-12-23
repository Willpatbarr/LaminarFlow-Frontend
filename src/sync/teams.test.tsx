import { afterEach, describe, expect, it, vi } from 'vitest'

import { bodyOf, ok, problem, stubFetch } from '@/testing/fetch'

import { joinTeam, startSync, stopSync, sync } from './store'
import { FakeWebSocket } from './testing/fakeSocket'
import { listRoutes, manualConnectivity, manualTimer, manualVisibility, ME, page, PROJECT, TEAM, ticket } from './testing/harness'

// Team membership in the sync layer (ADR 0009): the role read from the list, kept through a
// rename that carries none, `team.joined` listing again, and joining by code.

let names = 0
const freshName = () => `teams-test-${++names}-${Math.random().toString(36).slice(2)}`

afterEach(async () => {
    await stopSync()
    vi.unstubAllGlobals()
})

const settled = (check: () => void) => vi.waitFor(check)

const OTHER_TEAM = { ...TEAM, id: 'team-2', name: 'Design', my_role: 'member', statuses: [] }
const OTHER_PROJECT = { ...PROJECT, id: 'p-2', team_id: 'team-2', name: 'Site', key: 'SIT' }

async function open(routes: Parameters<typeof stubFetch>[0], online = true) {
    const net = manualConnectivity(online)
    const fetchMock = stubFetch(routes)
    await startSync(ME, {
        dbName: freshName(),
        timer: manualTimer().timer,
        connectivity: net.connectivity,
        socket: { WebSocketImpl: FakeWebSocket, visibility: manualVisibility().visibility, random: () => 0.999999 },
    })
    const lists = () => fetchMock.mock.calls.filter(([request]) => new URL(request.url).pathname === '/api/v1/teams/list').length
    return { net, fetchMock, lists }
}

describe('team membership', () => {
    it("keeps the account's role from the list, and a rename (role null) does not wipe it", async () => {
        await open(listRoutes([ticket()]))
        await settled(() => expect(sync.teams).toHaveLength(1))
        expect(sync.teams[0].my_role).toBe('owner')

        FakeWebSocket.last.hello()
        FakeWebSocket.last.receive({
            type: 'team.updated',
            actor_id: 'acc-other',
            at: '2026-01-01T00:00:00Z',
            team_id: 'team-1',
            team: { ...TEAM, name: 'Core team', my_role: null },
        })
        await settled(() => expect(sync.teams[0].name).toBe('Core team'))
        expect(sync.teams[0].my_role).toBe('owner')
    })

    it('lists everything again on team.joined, so the new team, its projects and tickets appear', async () => {
        let joined = false
        const { lists } = await open({
            ...listRoutes([ticket()]),
            'POST /api/v1/teams/list': () => page(joined ? [TEAM, OTHER_TEAM] : [TEAM]),
            'POST /api/v1/projects/list': () => page(joined ? [PROJECT, OTHER_PROJECT] : [PROJECT]),
            'POST /api/v1/tickets/list': () =>
                page(joined ? [ticket(), ticket({ id: 't-9', project_id: 'p-2', title: 'From Design', number: 3 })] : [ticket()]),
        })
        await settled(() => expect(sync.teams).toHaveLength(1))
        FakeWebSocket.last.hello()
        // The hello lists again too (the first list was done before the feed was live).
        await settled(() => expect(lists()).toBe(2))
        await settled(() => expect(sync.hydration).toBe('done'))
        const before = lists()

        joined = true
        FakeWebSocket.last.receive({ type: 'team.joined', actor_id: ME, at: '2026-01-01T00:00:00Z', team_id: 'team-2', team: OTHER_TEAM })

        await settled(() => expect(sync.teams.map((team) => team.id).sort()).toEqual(['team-1', 'team-2']))
        expect(lists()).toBe(before + 1)
        expect(sync.teams.find((team) => team.id === 'team-2')?.my_role).toBe('member')
        expect(sync.projects.map((project) => project.id).sort()).toEqual(['p-1', 'p-2'])
        expect(sync.tickets.find((row) => row.id === 't-9')?.title).toBe('From Design')
    })
})

describe('joinTeam', () => {
    it('sends the code, lists again and answers with the team', async () => {
        let joined = false
        const sent: unknown[] = []
        await open({
            ...listRoutes(),
            'POST /api/v1/teams/list': () => page(joined ? [OTHER_TEAM] : []),
            'POST /api/v1/projects/list': () => page(joined ? [OTHER_PROJECT] : []),
            'POST /api/v1/teams/join': async (request) => {
                sent.push(await bodyOf(request))
                joined = true
                return ok(OTHER_TEAM)
            },
        })
        await settled(() => expect(sync.hydrated).toBe(true))
        expect(sync.teams).toEqual([])

        const outcome = await joinTeam('ABCDEFGHJK')

        expect(sent).toEqual([{ code: 'ABCDEFGHJK' }])
        expect(outcome).toEqual({ ok: true, already: false, team: { id: 'team-2', workspace_id: 'ws-1', name: 'Design', my_role: 'member' } })
        // Already listed by the time it answers: the caller can switch to it at once.
        expect(sync.teams.map((team) => team.id)).toEqual(['team-2'])
        expect(sync.projects.map((project) => project.id)).toEqual(['p-2'])
    })

    it('says when the account was in the team already', async () => {
        await open({ ...listRoutes(), 'POST /api/v1/teams/join': () => ok(TEAM) })
        await settled(() => expect(sync.teams).toHaveLength(1))
        expect(await joinTeam('ABCDEFGHJK')).toMatchObject({ ok: true, already: true })
    })

    it('tells a wrong code, a throttle (with its wait) and a server failure apart', async () => {
        let answer = () => problem(404, 'invite_code_not_found')
        await open({ ...listRoutes(), 'POST /api/v1/teams/join': () => answer() })
        await settled(() => expect(sync.hydrated).toBe(true))

        expect(await joinTeam('ABCDEFGHJK')).toEqual({ ok: false, reason: 'not_found' })

        answer = () => {
            const response = problem(429, 'invite_code_throttled')
            response.headers.set('Retry-After', '312')
            return response
        }
        expect(await joinTeam('ABCDEFGHJK')).toEqual({ ok: false, reason: 'throttled', retryAfter: 312 })

        answer = () => problem(500, 'internal')
        expect(await joinTeam('ABCDEFGHJK')).toEqual({ ok: false, reason: 'server' })
    })

    it('does not try, or queue anything, while offline', async () => {
        const { fetchMock } = await open({ ...listRoutes(), 'POST /api/v1/teams/join': () => ok(TEAM) }, false)
        expect(await joinTeam('ABCDEFGHJK')).toEqual({ ok: false, reason: 'offline' })
        expect(fetchMock.mock.calls.some(([request]) => new URL(request.url).pathname === '/api/v1/teams/join')).toBe(false)
        expect(sync.outbox).toEqual([])
    })

    it('treats a request that got no answer as offline', async () => {
        await open({
            ...listRoutes(),
            'POST /api/v1/teams/join': () => {
                throw new TypeError('Failed to fetch')
            },
        })
        await settled(() => expect(sync.hydrated).toBe(true))
        expect(await joinTeam('ABCDEFGHJK')).toEqual({ ok: false, reason: 'offline' })
    })
})
