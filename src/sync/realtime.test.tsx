import { render, screen } from '@solidjs/testing-library'
import { For } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { problem, ok, stubFetch } from '@/testing/fetch'

import { onUnauthorized, resume, resumeFor, SAVED_VIEWS_EVERY_MS, startSync, stopSync, sync, ticketById, updateTicket } from './store'
import { FakeWebSocket } from './testing/fakeSocket'
import {
    deferred,
    listRoutes,
    manualConnectivity,
    manualTimer,
    manualVisibility,
    BOARD,
    ME,
    page,
    ticket,
} from './testing/harness'

// The socket, the engine and the store together, with a fake WebSocket and a
// manual clock. The engine's rules are tested in engine.test.ts and the
// transport's in socket.test.ts; this is that they are wired to each other.

let names = 0
const freshName = () => `realtime-test-${++names}-${Math.random().toString(36).slice(2)}`

afterEach(async () => {
    await stopSync()
    vi.unstubAllGlobals()
    // The protocol has the client write nothing, whatever happened in the test.
    for (const socket of FakeWebSocket.instances) expect(socket.sent).toEqual([])
})

const settled = (check: () => void) => vi.waitFor(check)

function frame(type: string, row: ReturnType<typeof ticket>) {
    return { type, ticket_id: row.id, version: row.version, actor_id: 'acc-other', at: row.updated_at, ticket: row }
}

// Starts sync with everything injectable injected, and counts list requests.
async function open(routes: Parameters<typeof stubFetch>[0] = listRoutes([ticket()])) {
    const clock = manualTimer()
    const net = manualConnectivity()
    const tab = manualVisibility()
    const fetchMock = stubFetch(routes)
    await startSync(ME, {
        dbName: freshName(),
        timer: clock.timer,
        connectivity: net.connectivity,
        socket: {
            WebSocketImpl: FakeWebSocket,
            visibility: tab.visibility,
            random: () => 0.999999,
        },
    })
    const lists = () =>
        fetchMock.mock.calls.filter(([request]) => new URL(request.url).pathname === '/api/v1/tickets/list')
            .length
    return { clock, net, tab, lists }
}

describe('the connection', () => {
    it('is not live until hello, and follows the socket after that', async () => {
        const { clock } = await open()
        expect(sync.connection).toBe('connecting')

        FakeWebSocket.last.open()
        expect(sync.connection).toBe('connecting')
        FakeWebSocket.last.receive({ type: 'hello' })
        expect(sync.connection).toBe('live')

        FakeWebSocket.last.drop()
        expect(sync.connection).toBe('reconnecting')

        clock.advance(clock.nextDelay()!)
        FakeWebSocket.last.hello()
        expect(sync.connection).toBe('live')
    })

    it('says offline the moment the browser does, without a word from the socket, and live again after online', async () => {
        const { net } = await open()
        FakeWebSocket.last.hello()
        expect(sync.connection).toBe('live')
        const first = FakeWebSocket.last

        net.goOffline()
        expect(sync.connection).toBe('offline')
        expect(first.closedByClient).not.toBeNull()

        net.goOnline()
        expect(sync.connection).toBe('reconnecting')
        FakeWebSocket.last.hello()
        expect(sync.connection).toBe('live')
    })

    it('listens for the window\'s own offline and online events by default', async () => {
        stubFetch(listRoutes())
        await startSync(ME, { dbName: freshName() })
        FakeWebSocket.last.hello()
        expect(sync.connection).toBe('live')

        window.dispatchEvent(new Event('offline'))
        expect(sync.connection).toBe('offline')

        window.dispatchEvent(new Event('online'))
        FakeWebSocket.last.hello()
        expect(sync.connection).toBe('live')
    })

    it('connects to the feed on the page\'s own origin by default', async () => {
        stubFetch(listRoutes())
        await startSync(ME, { dbName: freshName() })
        expect(FakeWebSocket.last.url).toBe(`ws://${location.host}/api/v1/ws`)
    })
})

// An older server's feed has no saved view events, so the client lists them again itself
// (LFW-71); a newer one announces them, and they show at once (LFW-128).
describe('saved views made or deleted by somebody else', () => {
    const view = (id: string, name: string) => ({
        id,
        team_id: 'team-1',
        project_id: 'p-1',
        board_id: null,
        layout: 'list',
        name,
        is_shared: true,
        owner_account_id: 'acc-other',
        config: {},
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
    })
    const names = () => sync.savedViews.map((row) => row.name).toSorted()

    async function openWith(savedViews: unknown[]) {
        const run = await open(listRoutes([ticket()], [], [], { savedViews }))
        await settled(() => expect(sync.hydrated).toBe(true))
        FakeWebSocket.last.hello()
        await settled(() => expect(sync.hydration).toBe('done'))
        return run
    }

    it('come and go without a reload, and without listing everything', async () => {
        const views = [view('sv-1', 'Old')]
        const { clock, lists } = await openWith(views)
        expect(names()).toEqual(['Old'])
        const before = lists()

        views.push(view('sv-2', 'New'))
        clock.advance(SAVED_VIEWS_EVERY_MS)
        await settled(() => expect(names()).toEqual(['New', 'Old']))

        views.shift()
        clock.advance(SAVED_VIEWS_EVERY_MS)
        await settled(() => expect(names()).toEqual(['New']))
        expect(lists()).toBe(before)
    })

    it('show at once when the feed announces them, without a list (LFW-128)', async () => {
        const { lists } = await openWith([view('sv-1', 'Old')])
        const asked = () =>
            vi.mocked(fetch).mock.calls.filter(([request]) => (request as Request).url.endsWith('/saved-views/list')).length
        const before = [lists(), asked()]
        const announce = (type: string, body: ReturnType<typeof view>) =>
            FakeWebSocket.last.receive({
                type: `saved_view.${type}`,
                saved_view_id: body.id,
                team_id: body.team_id,
                actor_id: 'acc-other',
                at: body.updated_at,
                saved_view: body,
            })

        announce('created', view('sv-2', 'New'))
        await settled(() => expect(names()).toEqual(['New', 'Old']))
        announce('updated', view('sv-1', 'Renamed'))
        await settled(() => expect(names()).toEqual(['New', 'Renamed']))
        announce('deleted', view('sv-2', 'New'))
        await settled(() => expect(names()).toEqual(['Renamed']))
        expect([lists(), asked()]).toEqual(before)
    })

    it('wait while the tab is hidden, and are asked for when it is shown', async () => {
        const views = [view('sv-1', 'Old')]
        const { clock, tab } = await openWith(views)
        const asked = () =>
            vi.mocked(fetch).mock.calls.filter(([request]) => (request as Request).url.endsWith('/saved-views/list')).length
        const before = asked()

        tab.hide()
        views.pop()
        clock.advance(SAVED_VIEWS_EVERY_MS)
        await new Promise((done) => setTimeout(done, 20))
        expect(asked()).toBe(before)

        tab.show()
        await settled(() => expect(names()).toEqual([]))
    })

    it('stay as they are when the list fails, and are asked for again', async () => {
        const views = [view('sv-1', 'Old')]
        let down = false
        const routes = listRoutes([ticket()], [], [], { savedViews: views })
        const { clock } = await open({
            ...routes,
            'POST /api/v1/saved-views/list': () =>
                down ? problem(503, 'service_unavailable') : routes['POST /api/v1/saved-views/list'](),
        })
        await settled(() => expect(sync.hydrated).toBe(true))

        down = true
        views.pop()
        clock.advance(SAVED_VIEWS_EVERY_MS)
        await new Promise((done) => setTimeout(done, 20))
        expect(names()).toEqual(['Old'])
        expect(sync.hydration).toBe('done')

        down = false
        clock.advance(SAVED_VIEWS_EVERY_MS)
        await settled(() => expect(names()).toEqual([]))
    })
})

describe('remote changes', () => {
    it('land in the store and on screen, and an echo changes nothing', async () => {
        await open()
        await settled(() => expect(sync.hydrated).toBe(true))
        render(() => (
            <ul>
                <For each={sync.tickets}>{(row) => <li>{row.title}</li>}</For>
            </ul>
        ))
        FakeWebSocket.last.hello()
        expect(screen.getByText('Write the outbox')).toBeInTheDocument()

        FakeWebSocket.last.receive(frame('ticket.updated', ticket({ title: 'Changed by someone', version: 2 })))
        expect(await screen.findByText('Changed by someone')).toBeInTheDocument()
        expect(screen.queryByText('Write the outbox')).not.toBeInTheDocument()

        FakeWebSocket.last.receive(frame('ticket.created', ticket({ id: 't-2', title: 'Brand new' })))
        expect(await screen.findByText('Brand new')).toBeInTheDocument()

        // The same version again: nothing happens, and the row is untouched.
        const row = ticketById('t-1')
        FakeWebSocket.last.receive(frame('ticket.updated', ticket({ title: 'Echo', version: 2 })))
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(ticketById('t-1')).toBe(row)
        expect(screen.queryByText('Echo')).not.toBeInTheDocument()

        FakeWebSocket.last.receive(frame('ticket.archived', ticket({ id: 't-2', version: 2 })))
        await settled(() => expect(screen.queryByText('Brand new')).not.toBeInTheDocument())
    })

    it('are ignored when malformed, and the connection survives', async () => {
        await open()
        await settled(() => expect(sync.hydrated).toBe(true))
        FakeWebSocket.last.hello()

        FakeWebSocket.last.receive('{{{')
        FakeWebSocket.last.receive({ type: 'ticket.updated', ticket: { id: 7 } })
        FakeWebSocket.last.receive({ type: 'something.new', ticket_id: 'x' })
        FakeWebSocket.last.receive(frame('ticket.updated', ticket({ title: 'Still works', version: 2 })))

        await settled(() => expect(ticketById('t-1')?.title).toBe('Still works'))
        expect(sync.connection).toBe('live')
    })
})

describe('closing the gap', () => {
    it('does not list again for the first hello while the first list is still on the wire', async () => {
        const tickets = deferred()
        const { lists } = await open({ ...listRoutes(), 'POST /api/v1/tickets/list': () => tickets.promise })
        await settled(() => expect(lists()).toBe(1))

        FakeWebSocket.last.hello()
        tickets.resolve(page([ticket()]))
        await settled(() => expect(sync.hydrated).toBe(true))
        await new Promise((resolve) => setTimeout(resolve, 20))

        expect(lists()).toBe(1)
    })

    it('lists again for the first hello when the first list had already finished', async () => {
        const { lists } = await open()
        await settled(() => expect(sync.hydrated).toBe(true))
        expect(lists()).toBe(1)

        FakeWebSocket.last.hello()

        await settled(() => expect(lists()).toBe(2))
    })

    it('lists exactly once after each reconnect', async () => {
        const { clock, lists } = await open()
        await settled(() => expect(sync.hydrated).toBe(true))
        FakeWebSocket.last.hello()
        await settled(() => expect(lists()).toBe(2))

        for (const expected of [3, 4]) {
            FakeWebSocket.last.drop()
            // Down and failing for a while does not list; only getting back does.
            clock.advance(clock.nextDelay()!)
            FakeWebSocket.last.drop()
            clock.advance(clock.nextDelay()!)
            expect(lists()).toBe(expected - 1)

            FakeWebSocket.last.hello()
            await settled(() => expect(lists()).toBe(expected))
            await new Promise((resolve) => setTimeout(resolve, 20))
            expect(lists()).toBe(expected)
        }
    })

    it('reconnects on `online` and when the tab is shown again', async () => {
        const { clock, net, tab } = await open()
        FakeWebSocket.last.hello()
        FakeWebSocket.last.drop()
        expect(FakeWebSocket.instances).toHaveLength(1)

        net.goOnline()
        expect(FakeWebSocket.instances).toHaveLength(2)

        FakeWebSocket.last.drop()
        tab.show()
        expect(FakeWebSocket.instances).toHaveLength(3)
        expect(clock.nextDelay()).not.toBe(0)
    })
})

describe('when the session is gone', () => {
    it('closes the socket on a 401, stays closed, and comes back on resume()', async () => {
        const { clock, net, tab } = await open({
            ...listRoutes([ticket()]),
            'PUT /api/v1/tickets/t-1': () => problem(401, 'unauthorized'),
        })
        await settled(() => expect(sync.hydrated).toBe(true))
        FakeWebSocket.last.hello()
        expect(sync.connection).toBe('live')

        await updateTicket('t-1', { title: 'Mine' })
        await settled(() => expect(sync.paused).toBe(true))

        expect(FakeWebSocket.instances[0].closedByClient).not.toBeNull()
        expect(sync.connection).toBe('offline')
        net.goOnline()
        tab.show()
        clock.advance(120_000)
        expect(FakeWebSocket.instances).toHaveLength(1)

        stubFetch({
            ...listRoutes([ticket()]),
            'PUT /api/v1/tickets/t-1': () => ok(ticket({ title: 'Mine', version: 2, updated_by: ME })),
        })
        await resume()

        expect(FakeWebSocket.instances).toHaveLength(2)
        FakeWebSocket.last.hello()
        expect(sync.connection).toBe('live')
    })

    // LFW-88: the server closes a signed-out session's feed with 4401. The
    // socket holds (retrying would be refused), the banner is asked for, and
    // signing in again is what opens it. Unpausing the engine is not enough.
    it('holds the socket after a 4401 close and opens it again on signing in', async () => {
        const { clock } = await open()
        await settled(() => expect(sync.hydrated).toBe(true))
        FakeWebSocket.last.hello()
        const signedOut = vi.fn()
        const off = onUnauthorized(signedOut)

        FakeWebSocket.last.closeWith(4401, 'signed_out')
        off()
        expect(signedOut).toHaveBeenCalledTimes(1)
        expect(sync.connection).toBe('offline')
        clock.advance(120_000)
        expect(FakeWebSocket.instances).toHaveLength(1)

        await resumeFor('acc-someone-else')
        expect(FakeWebSocket.instances).toHaveLength(1)

        await resumeFor(ME)
        expect(FakeWebSocket.instances).toHaveLength(2)
        FakeWebSocket.last.hello()
        expect(sync.connection).toBe('live')

        // resume() is the same way back.
        FakeWebSocket.last.closeWith(4401, 'signed_out')
        await resume()
        expect(FakeWebSocket.instances).toHaveLength(3)
    })

    it('does not open a socket for a session that was refused at the first list', async () => {
        const { clock } = await open({ 'POST /api/v1/teams/list': () => problem(401, 'unauthorized') })
        await settled(() => expect(sync.paused).toBe(true))

        expect(FakeWebSocket.instances[0].closedByClient).not.toBeNull()
        clock.advance(120_000)
        expect(FakeWebSocket.instances).toHaveLength(1)
        expect(sync.connection).toBe('offline')
    })
})

describe('stopping', () => {
    it('closes the socket and cancels every timer', async () => {
        const { clock, net, tab } = await open()
        await settled(() => expect(sync.hydrated).toBe(true))
        FakeWebSocket.last.hello()
        FakeWebSocket.last.drop()
        expect(clock.nextDelay()).not.toBeNull()

        await stopSync()

        expect(clock.nextDelay()).toBeNull()
        expect(sync.connection).toBe('offline')
        net.goOnline()
        tab.show()
        expect(FakeWebSocket.instances).toHaveLength(1)
        expect(tab.listening).toBe(0)
    })

    it('closes a live socket', async () => {
        await open()
        FakeWebSocket.last.hello()

        await stopSync()

        expect(FakeWebSocket.last.closedByClient).not.toBeNull()
    })
})

describe('a team or project renamed elsewhere (LAM-149)', () => {
    it('takes only the name, and keeps the rest of the project', async () => {
        await open()
        await settled(() => expect(sync.hydrated).toBe(true))
        FakeWebSocket.last.hello()

        FakeWebSocket.last.receive({
            type: 'team.updated',
            team_id: 'team-1',
            actor_id: 'acc-other',
            at: '2026-01-01T00:00:00Z',
            team: { id: 'team-1', workspace_id: 'ws-1', name: 'Platform', statuses: [], aspect_types: [] },
        })
        await settled(() => expect(sync.teams[0]?.name).toBe('Platform'))
        expect(sync.statuses.length).toBeGreaterThan(0)

        FakeWebSocket.last.receive({
            type: 'project.updated',
            project_id: 'p-1',
            team_id: 'team-1',
            actor_id: 'acc-other',
            at: '2026-01-01T00:00:00Z',
            project: { id: 'p-1', team_id: 'team-1', name: 'Renamed', board_id: null, columns: [] },
        })
        await settled(() => expect(sync.projects[0]).toMatchObject({ id: 'p-1', team_id: 'team-1', name: 'Renamed' }))
    })

    it('keeps the statuses a rename frame leaves out, and the name a repeated frame already has', async () => {
        await open()
        await settled(() => expect(sync.hydrated).toBe(true))
        FakeWebSocket.last.hello()
        const before = sync.statuses.length

        FakeWebSocket.last.receive({
            type: 'team.updated',
            team_id: 'team-1',
            actor_id: 'acc-other',
            at: '2026-01-01T00:00:00Z',
            team: { id: 'team-1', workspace_id: 'ws-1', name: 'Renamed again', statuses: [], aspect_types: [] },
        })
        await settled(() => expect(sync.teams[0]?.name).toBe('Renamed again'))
        expect(sync.teams).toHaveLength(1)
        expect(sync.statuses).toHaveLength(before)
    })
})

describe('a team or project created elsewhere (LAM-199)', () => {
    it('inserts an unknown team with its seeded statuses, and an unknown project, from the frame', async () => {
        const teams = [{ id: 'team-1', workspace_id: 'ws-1', name: 'Team' }] as Record<string, unknown>[]
        const projects = [{ id: 'p-1', team_id: 'team-1', name: 'Project' }] as Record<string, unknown>[]
        const base = listRoutes([ticket()])
        const board = { ...BOARD, id: 'b-2', project_id: 'p-2', name: 'Runtime board', columns: [] }
        const { lists } = await open({
            ...base,
            'POST /api/v1/teams/list': () => page(teams),
            'POST /api/v1/projects/list': () => page(projects),
            'GET /api/v1/boards/b-2': () => ok(board),
        })
        await settled(() => expect(sync.hydrated).toBe(true))
        FakeWebSocket.last.hello()
        const known = sync.teams.length
        // Going live catches up with a hydration of its own; let that finish before counting.
        await settled(() => expect(sync.connection).toBe('live'))
        await new Promise((resolve) => setTimeout(resolve, 100))
        const passes = lists()

        const statuses = [
            { id: 'st-a', name: 'To Do', color: 'slate', position: 1, category: 'not_started' },
            { id: 'st-b', name: 'Done', color: 'green', position: 2, category: 'done' },
        ]
        FakeWebSocket.last.receive({
            type: 'team.updated',
            team_id: 'team-2',
            actor_id: 'acc-other',
            at: '2026-01-01T00:00:00Z',
            team: { id: 'team-2', workspace_id: 'ws-1', name: 'Growth', statuses, aspect_types: [] },
        })
        await settled(() => expect(sync.teams).toHaveLength(known + 1))
        expect(sync.teams.find((t) => t.id === 'team-2')).toMatchObject({ workspace_id: 'ws-1', name: 'Growth' })
        await settled(() => expect(sync.statuses.filter((st) => st.team_id === 'team-2').map((st) => st.id).sort()).toEqual(['st-a', 'st-b']))

        FakeWebSocket.last.receive({
            type: 'project.updated',
            project_id: 'p-2',
            team_id: 'team-2',
            actor_id: 'acc-other',
            at: '2026-01-01T00:00:00Z',
            project: { id: 'p-2', team_id: 'team-2', name: 'Runtime', board_id: 'b-2', columns: [] },
        })
        await settled(() => expect(sync.projects.find((p) => p.id === 'p-2')).toMatchObject({ team_id: 'team-2', name: 'Runtime' }))
        // Its board is fetched alone, and nothing is re-listed: a hydration of a busy workspace
        // is slow, and one ran per frame.
        await settled(() => expect(sync.boards.find((b) => b.id === 'b-2')).toMatchObject({ project_id: 'p-2', name: 'Runtime board' }))
        expect(lists()).toBe(passes)
    })
})
