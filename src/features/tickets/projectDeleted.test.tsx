import { screen, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, sync, wipeLocalData } from '@/sync'
import { FakeWebSocket } from '@/sync/testing/fakeSocket'
import { listRoutes, page, PROJECT, ticket } from '@/sync/testing/harness'
import { openApp, startAnonymous } from '@/testing/app'

// LFS-86: a project deleted elsewhere arrives as `project.deleted` alone. The page that showed it,
// one of its tickets or one of its views says it is not found, rather than crashing or showing
// another project's tickets under the old name.

let disconnect = () => {}

beforeEach(async () => {
    await startAnonymous()
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

const OTHER = { id: 'p-2', team_id: 'team-1', name: 'Other', board_id: null, columns: [] }
const VIEW = {
    id: 'sv-1',
    team_id: 'team-1',
    project_id: 'p-1',
    board_id: null,
    layout: 'list',
    name: 'Launch bugs',
    is_shared: false,
    owner_account_id: 'acc-me',
    config: {},
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
}

// The app at `url`, with project p-1 (ticket t-1, view sv-1) and p-2. The server keeps listing p-1,
// so only the frame can take it away.
async function opened(url: string) {
    const history = await openApp(url, {
        ...listRoutes([ticket({ id: 't-1' }), ticket({ id: 't-2', project_id: 'p-2', title: 'Elsewhere' })], [], [], {
            savedViews: [VIEW],
        }),
        'POST /api/v1/projects/list': () => page([PROJECT, OTHER]),
    })
    await waitFor(() => expect(sync.projects).toHaveLength(2))
    // Live, so the frame below is heard. The list this `hello` starts runs before the frame is
    // applied (both go through the engine's one worker), so it cannot bring the project back.
    FakeWebSocket.last.hello()
    await waitFor(() => expect(sync.savedViews).toHaveLength(1))
    const remove = async () => {
        FakeWebSocket.last.receive({
            type: 'project.deleted',
            actor_id: 'acc-other',
            at: '2026-01-02T00:00:00Z',
            project_id: 'p-1',
            team_id: 'team-1',
            project: PROJECT,
        })
        await waitFor(() => expect(sync.projects.map((p) => p.id)).toEqual(['p-2']))
    }
    return { remove, history }
}

describe('a project deleted elsewhere (LFS-86)', () => {
    it('takes its tickets and saved views out of the store', async () => {
        const { remove } = await opened('/tickets')
        await remove()
        expect(sync.tickets.map((t) => t.id)).toEqual(['t-2'])
        expect(sync.savedViews).toEqual([])
    })

    it('turns its open project page into "Project not found"', async () => {
        const { remove } = await opened('/projects/p-1')
        expect(await screen.findByRole('heading', { name: 'Launch' })).toBeInTheDocument()
        await remove()
        expect(await screen.findByRole('heading', { name: 'Project not found' })).toBeInTheDocument()
    })

    it('turns one of its open tickets into "Ticket not found"', async () => {
        const { remove } = await opened('/tickets/t-1')
        expect(await screen.findByLabelText('Title')).toHaveValue('Write the outbox')
        await remove()
        expect(await screen.findByRole('heading', { name: 'Ticket not found' })).toBeInTheDocument()
    })

    it('says one of its views is not found', async () => {
        const { remove, history } = await opened('/tickets')
        await remove()
        history.set({ value: '/views/sv-1' })
        expect(await screen.findByRole('heading', { name: 'View not found' })).toBeInTheDocument()
    })
})
