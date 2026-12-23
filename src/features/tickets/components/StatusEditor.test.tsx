import { cleanup, screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, stopSync, sync, wipeLocalData } from '@/sync'
import { FakeWebSocket } from '@/sync/testing/fakeSocket'
import { BOARD, listRoutes, page, PROJECT, TEAM, ticket } from '@/sync/testing/harness'
import { openApp, ME_BODY } from '@/testing/app'
import { bodyOf, ok, problem } from '@/testing/fetch'
import { ALL_PERMISSIONS } from '@/testing/permissions'

import { columnsShowing, deletedToast, restoredColumns } from './DeletedStatusToast'
import { defaultMoveTarget, reorderedIds } from './StatusEditor'

// The editor on its team-settings page, against the real store and engine with
// only fetch stubbed.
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
const BASE = `/api/v1/teams/${TEAM.id}/statuses`

// The change feed's word that a board's columns changed; it carries the whole board.
const boardFrame = (board: typeof BOARD) => ({
    type: 'board.column.updated',
    actor_id: 'acc-other',
    at: '2026-01-01T00:00:01Z',
    project_id: board.project_id,
    board_id: board.id,
    board,
})

const rows = () => within(screen.getByRole('list', { name: 'Status order' })).getAllByRole('listitem')
const nameOf = (row: HTMLElement) => (within(row).getByRole('textbox') as HTMLInputElement).value

describe('reorderedIds', () => {
    it('moves one id to a place and keeps the rest in order', () => {
        expect(reorderedIds(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b'])
        expect(reorderedIds(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'c', 'a'])
        expect(reorderedIds(['a', 'b', 'c'], 'b', 9)).toEqual(['a', 'c', 'b'])
    })
})

describe('Undo of a status delete (LKIT-34)', () => {
    const col = (id: string, status_ids: string[]) => ({ id, name: id, position: 1, is_visible: true, status_ids })

    it('finds the columns that showed the status, board by board', () => {
        const boards = [
            { id: 'b-1', project_id: 'p-1', name: 'Core', group_by: 'status', version: 1, columns: [col('c-todo', ['s-todo']), col('c-doing', ['s-doing', 's-review'])] },
            { id: 'b-2', project_id: 'p-2', name: 'Web', group_by: 'status', version: 1, columns: [] },
        ]
        expect(columnsShowing('s-review', boards)).toEqual(new Map([['b-1', new Set(['c-doing'])]]))
    })

    it('takes the new status out of where the server put it and back into its old column', () => {
        const now = [col('c-todo', ['s-todo', 's-new']), col('c-doing', ['s-doing', 's-old']), col('c-added', ['s-new'])]
        expect(restoredColumns(now, 's-new', 's-old', new Set(['c-doing']), new Set(['c-todo', 'c-doing']))).toEqual({
            columns: [col('c-todo', ['s-todo']), col('c-doing', ['s-doing', 's-new'])],
            drop: ['c-added'],
        })
    })

    it('says where archived tickets went', () => {
        expect(deletedToast('Review', 'In Progress')).toEqual({
            title: 'Deleted status “Review”',
            detail: 'Archived tickets in it, if any, moved to In Progress.',
        })
    })
})

describe('defaultMoveTarget', () => {
    const statuses = [
        { id: 'a', category: 'not_started' },
        { id: 'b', category: 'in_progress' },
        { id: 'c', category: 'in_progress' },
        { id: 'd', category: 'done' },
    ] as const

    it('picks the first status of the same category', () => {
        expect(defaultMoveTarget({ category: 'in_progress' }, [statuses[0], statuses[2], statuses[3]])).toBe('c')
        expect(defaultMoveTarget({ category: 'in_progress' }, [statuses[0], statuses[1], statuses[2]])).toBe('b')
    })

    it('falls back to the first status when no other has the category', () => {
        expect(defaultMoveTarget({ category: 'done' }, [statuses[0], statuses[1]])).toBe('a')
    })

    it('is empty when there is nothing to move to', () => {
        expect(defaultMoveTarget({ category: 'done' }, [])).toBe('')
    })
})

it('lists the team\'s statuses in order on the settings page, reachable from the team page', async () => {
    await openApp(`/teams/${TEAM.id}`, listRoutes())
    expect(await screen.findByRole('link', { name: 'Team settings' })).toHaveAttribute('href', SETTINGS)

    const history = await openApp(SETTINGS, listRoutes())
    expect(history.get()).toBe(SETTINGS)
    expect(await screen.findByRole('heading', { name: 'Team settings' })).toBeInTheDocument()
    await waitFor(() => expect(rows().map(nameOf)).toEqual(['To Do', 'In Progress', 'Done']))
})

it('renames a status when the field is left, and sends the new name', async () => {
    const user = userEvent.setup()
    let body: unknown
    await openApp(SETTINGS, {
        ...listRoutes(),
        [`PUT ${BASE}/s-todo`]: async (request) => {
            body = await bodyOf(request)
            return ok({ ...TEAM.statuses[0], name: 'Backlog' })
        },
    })
    const field = await screen.findByLabelText('Name of To Do')

    await user.clear(field)
    await user.type(field, 'Backlog')
    await user.tab()

    await waitFor(() => expect(rows().map(nameOf)).toEqual(['Backlog', 'In Progress', 'Done']))
    await waitFor(() => expect(body).toMatchObject({ name: 'Backlog' }))
})

describe('a rename and the board columns (LFW-64)', () => {
    const done = { ...TEAM.statuses[2], name: 'Finished' }

    // Renames "Done" with `board` loaded; `columnBodies` collects the column writes.
    async function renameDone(board: typeof BOARD) {
        const user = userEvent.setup()
        const columnBodies: unknown[] = []
        let renamed = false
        let server = board
        await openApp(SETTINGS, {
            ...listRoutes([ticket({ id: 't-1', status_id: 's-doing' })], [], [board]),
            [`PUT ${BASE}/s-done`]: () => {
                renamed = true
                return ok(done)
            },
            'PUT /api/v1/boards/b-1/columns/c-done': async (request) => {
                const body = (await bodyOf(request)) as { name: string }
                columnBodies.push(body)
                server = { ...server, columns: server.columns.map((column) => (column.id === 'c-done' ? { ...column, name: body.name } : column)) }
                return ok(server.columns[2])
            },
            'GET /api/v1/boards/b-1': () => ok(server),
        })
        const field = await screen.findByLabelText('Name of Done')
        await user.clear(field)
        await user.type(field, 'Finished{Enter}')
        await waitFor(() => expect(renamed).toBe(true))

        // What the board calls the column, as the delete dialog says it.
        await user.click(screen.getByRole('button', { name: 'Delete In Progress' }))
        const dialog = await screen.findByRole('dialog', { name: /Delete .In Progress./ })
        await user.selectOptions(within(dialog).getByLabelText('Move tickets to'), 'Finished')
        return { columnBodies, dialog }
    }

    it('renames the column that still has its status\'s name', async () => {
        const { columnBodies, dialog } = await renameDone(BOARD)

        await waitFor(() => expect(dialog).toHaveTextContent('the “Finished” column'))
        await waitFor(() => expect(columnBodies).toEqual([{ name: 'Finished', is_visible: true }]))
    })

    it('leaves a column that was renamed by hand', async () => {
        const { columnBodies, dialog } = await renameDone({
            ...BOARD,
            columns: BOARD.columns.map((column) => (column.id === 'c-done' ? { ...column, name: 'Shipped' } : column)),
        })

        expect(dialog).toHaveTextContent('the “Shipped” column')
        expect(columnBodies).toEqual([])
    })
})

it('moves a status down with its button, as one reorder of the whole team', async () => {
    const user = userEvent.setup()
    let order: unknown
    await openApp(SETTINGS, {
        ...listRoutes(),
        [`POST ${BASE}/reorder`]: async (request) => {
            order = ((await bodyOf(request)) as { status_ids: string[] }).status_ids
            return ok({ ...TEAM, statuses: [TEAM.statuses[1], TEAM.statuses[0], TEAM.statuses[2]].map((s, i) => ({ ...s, position: i + 1 })) })
        },
    })
    await screen.findByLabelText('Name of To Do')

    await user.click(screen.getByRole('button', { name: 'Move To Do down' }))

    await waitFor(() => expect(rows().map(nameOf)).toEqual(['In Progress', 'To Do', 'Done']))
    await waitFor(() => expect(order).toEqual(['s-doing', 's-todo', 's-done']))
})

it('adds a status at the end', async () => {
    const user = userEvent.setup()
    let body: unknown
    await openApp(SETTINGS, {
        ...listRoutes(),
        [`POST ${BASE}`]: async (request) => {
            body = await bodyOf(request)
            return ok({ id: 's-new', name: 'Review', color: 'slate', position: 4, category: 'not_started' })
        },
    })
    await screen.findByLabelText('Name of To Do')

    await user.type(screen.getByLabelText('New status name'), 'Review')
    await user.click(screen.getByRole('button', { name: 'Add status' }))

    await waitFor(() => expect(rows().map(nameOf)).toEqual(['To Do', 'In Progress', 'Done', 'Review']))
    await waitFor(() => expect(body).toEqual({ name: 'Review', color: 'slate', category: 'not_started', position: 4 }))
})

// LAM-192: an existing status can be recoloured, by hue name.
describe('colour', () => {
    it('shows the hue the status is drawn in and sends the chosen hue name', async () => {
        const user = userEvent.setup()
        let body: unknown
        await openApp(SETTINGS, {
            ...listRoutes(),
            [`PUT ${BASE}/s-todo`]: async (request) => {
                body = await bodyOf(request)
                return ok({ ...TEAM.statuses[0], color: 'violet' })
            },
        })
        const select = (await screen.findByLabelText('Colour of To Do')) as HTMLSelectElement
        expect(select.value).toBe('slate') // the seed's #94a3b8

        await user.selectOptions(select, 'Violet')

        await waitFor(() => expect(body).toMatchObject({ color: 'violet' }))
        await waitFor(() => expect((screen.getByLabelText('Colour of To Do') as HTMLSelectElement).value).toBe('violet'))
    })

    it('is disabled with a tooltip without team:write', async () => {
        await openApp(SETTINGS, listRoutes(), { ...ME_BODY, permissions: ALL_PERMISSIONS.filter((p) => p !== 'team:write') })
        const select = await screen.findByLabelText('Colour of To Do')
        expect(select).toBeDisabled()
        expect(select.closest('.status-editor__colour')).toHaveAttribute('title', "You don't have permission to recolour statuses.")
    })
})

// LAM-219: each status shows its category, and it can be changed.
describe('category', () => {
    it('shows each status\'s category and sends the chosen one', async () => {
        const user = userEvent.setup()
        let body: unknown
        await openApp(SETTINGS, {
            ...listRoutes(),
            [`PUT ${BASE}/s-todo`]: async (request) => {
                body = await bodyOf(request)
                return ok({ ...TEAM.statuses[0], category: 'in_progress' })
            },
        })
        const select = (await screen.findByLabelText('Category of To Do')) as HTMLSelectElement
        expect(select.value).toBe('not_started')
        expect((screen.getByLabelText('Category of In Progress') as HTMLSelectElement).value).toBe('in_progress')
        expect((screen.getByLabelText('Category of Done') as HTMLSelectElement).value).toBe('done')

        await user.selectOptions(select, 'In progress')

        await waitFor(() => expect(body).toMatchObject({ category: 'in_progress' }))
        await waitFor(() => expect((screen.getByLabelText('Category of To Do') as HTMLSelectElement).value).toBe('in_progress'))
    })

    it('is disabled with a tooltip without team:write', async () => {
        await openApp(SETTINGS, listRoutes(), { ...ME_BODY, permissions: ALL_PERMISSIONS.filter((p) => p !== 'team:write') })
        const select = await screen.findByLabelText('Category of To Do')
        expect(select).toBeDisabled()
        expect(select.closest('.status-editor__colour')).toHaveAttribute('title', "You don't have permission to change status categories.")
    })
})

describe('delete', () => {
    it('asks where the tickets go when some use the status, and sends move_to', async () => {
        const user = userEvent.setup()
        let query = ''
        await openApp(SETTINGS, {
            ...listRoutes([ticket({ id: 't-1', status_id: 's-doing' }), ticket({ id: 't-2', status_id: 's-doing' })]),
            [`DELETE ${BASE}/s-doing`]: (request) => {
                query = new URL(request.url).search
                return new Response(null, { status: 204 })
            },
        })
        await screen.findByLabelText('Name of In Progress')

        await user.click(screen.getByRole('button', { name: 'Delete In Progress' }))
        const dialog = await screen.findByRole('dialog', { name: /Delete .In Progress./ })
        expect(dialog).toHaveTextContent('2 tickets use this status')
        await user.selectOptions(within(dialog).getByLabelText('Move tickets to'), 'Done')
        await user.click(within(dialog).getByRole('button', { name: 'Delete status' }))

        await waitFor(() => expect(rows().map(nameOf)).toEqual(['To Do', 'Done']))
        await waitFor(() => expect(query).toBe('?move_to=s-done'))
    })

    it('names the board column the moved tickets land in (LAM-202)', async () => {
        const user = userEvent.setup()
        await openApp(SETTINGS, listRoutes([ticket({ id: 't-1', status_id: 's-doing' })], [], [BOARD]))
        await screen.findByLabelText('Name of In Progress')

        await user.click(screen.getByRole('button', { name: 'Delete In Progress' }))
        const dialog = await screen.findByRole('dialog', { name: /Delete .In Progress./ })
        await user.selectOptions(within(dialog).getByLabelText('Move tickets to'), 'Done')
        expect(dialog).toHaveTextContent('the “Done” column')
    })

    it('preselects a status of the same category, and the landing line follows the selection (LAM-219)', async () => {
        const user = userEvent.setup()
        const review = { id: 's-review', name: 'In Review', color: '#a855f7', position: 4, category: 'in_progress' }
        const base = listRoutes([ticket({ id: 't-1', status_id: 's-doing' })], [], [BOARD])
        await openApp(SETTINGS, {
            ...base,
            'POST /api/v1/teams/list': () => page([{ ...TEAM, statuses: [...TEAM.statuses, review] }]),
        })
        await screen.findByLabelText('Name of In Review')

        await user.click(screen.getByRole('button', { name: 'Delete In Progress' }))
        const dialog = await screen.findByRole('dialog', { name: /Delete .In Progress./ })
        const select = within(dialog).getByLabelText('Move tickets to') as HTMLSelectElement
        expect(select.value).toBe('s-review')
        expect(dialog).toHaveTextContent('no column holds that status')

        await user.selectOptions(select, 'Done')
        expect(dialog).toHaveTextContent('the “Done” column')
    })

    // LKIT-34: a status no open ticket uses goes at once, and Undo is the way back.
    it('deletes a status no open ticket uses at once, and Undo makes it again in its board column', async () => {
        const user = userEvent.setup()
        let deleteQuery = ''
        let made: unknown
        const columnCalls: string[] = []
        const afterDelete = { ...BOARD, columns: BOARD.columns.map((column) => (column.id === 'c-done' ? { ...column, status_ids: [] } : column)) }
        // LAM-202: no other column holds a done status, so the server makes one for it.
        const added = { id: 'c-added', board_id: 'b-1', name: 'Done', position: 4, is_visible: true, status_ids: ['s-done-2'] }
        const afterCreate = { ...afterDelete, columns: [...afterDelete.columns, added] }
        let onServer = BOARD
        await openApp(SETTINGS, {
            ...listRoutes([], [], [BOARD]),
            [`DELETE ${BASE}/s-done`]: (request) => {
                deleteQuery = new URL(request.url).search
                onServer = afterDelete
                return new Response(null, { status: 204 })
            },
            [`POST ${BASE}`]: async (request) => {
                made = await bodyOf(request)
                onServer = afterCreate
                return ok({ ...TEAM.statuses[2], id: 's-done-2' }, 201)
            },
            'DELETE /api/v1/boards/b-1/columns/c-added': () => {
                columnCalls.push('delete c-added')
                return new Response(null, { status: 204 })
            },
            'PUT /api/v1/boards/b-1/columns/c-done/statuses': async (request) => {
                columnCalls.push(`c-done ${JSON.stringify(await bodyOf(request))}`)
                return ok(BOARD)
            },
            'GET /api/v1/boards/b-1': () => ok(onServer),
        })
        await screen.findByLabelText('Name of Done')
        await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0))
        FakeWebSocket.last.hello()

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(await screen.findByText('Deleted status “Done”')).toBeInTheDocument()
        expect(screen.getByText('Archived tickets in it, if any, moved to To Do.')).toBeInTheDocument()
        await waitFor(() => expect(rows().map(nameOf)).toEqual(['To Do', 'In Progress']))
        await waitFor(() => expect(deleteQuery).toBe('?move_to=s-todo'))
        FakeWebSocket.last.receive(boardFrame(afterDelete))

        await user.click(screen.getByRole('button', { name: 'Undo' }))
        expect(screen.queryByText('Deleted status “Done”')).not.toBeInTheDocument()
        await waitFor(() => expect(made).toEqual({ name: 'Done', color: TEAM.statuses[2].color, category: 'done', position: 3 }))
        await waitFor(() => expect(rows().map(nameOf)).toEqual(['To Do', 'In Progress', 'Done']))
        FakeWebSocket.last.receive(boardFrame(afterCreate))

        // Back in the column that showed it, and the column made for it is gone.
        await waitFor(() => expect(columnCalls).toEqual(['delete c-added', 'c-done {"status_ids":["s-done-2"]}']))
    })

    // The server state for the Undo tests below: the delete and the create change the board.
    function undoServer(options: { refuseDelete?: boolean; refuseCreate?: boolean; afterCreate?: typeof BOARD } = {}) {
        const calls: string[] = []
        const afterDelete = { ...BOARD, columns: BOARD.columns.map((column) => (column.id === 'c-done' ? { ...column, status_ids: [] } : column)) }
        const added = { id: 'c-added', board_id: 'b-1', name: 'Done', position: 4, is_visible: true, status_ids: ['s-done-2'] }
        let onServer = BOARD
        const routes = {
            ...listRoutes([], [], [BOARD]),
            [`DELETE ${BASE}/s-done`]: () => {
                calls.push('delete')
                if (options.refuseDelete) return problem(403, 'forbidden')
                onServer = afterDelete
                return new Response(null, { status: 204 })
            },
            [`POST ${BASE}`]: () => {
                calls.push('create')
                if (options.refuseCreate) return problem(403, 'forbidden')
                onServer = options.afterCreate ?? { ...afterDelete, columns: [...afterDelete.columns, added] }
                return ok({ ...TEAM.statuses[2], id: 's-done-2' }, 201)
            },
            'DELETE /api/v1/boards/b-1/columns/c-added': () => {
                calls.push('delete c-added')
                return new Response(null, { status: 204 })
            },
            'PUT /api/v1/boards/b-1/columns/c-done/statuses': async (request: Request) => {
                calls.push(`c-done ${JSON.stringify(await bodyOf(request))}`)
                return ok(BOARD)
            },
            'PUT /api/v1/boards/b-1/columns/c-added/statuses': async (request: Request) => {
                calls.push(`c-added ${JSON.stringify(await bodyOf(request))}`)
                return ok(BOARD)
            },
            'GET /api/v1/boards/b-1': () => ok(onServer),
        }
        return { routes, calls }
    }

    it('withdraws a delete still waiting offline: the same status comes back and nothing is sent (LKIT-34)', async () => {
        const user = userEvent.setup()
        const { routes, calls } = undoServer()
        await openApp(SETTINGS, routes)
        await screen.findByLabelText('Name of Done')
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        expect(await screen.findByText('Deleted status “Done”')).toBeInTheDocument()
        await waitFor(() => expect(rows().map(nameOf)).toEqual(['To Do', 'In Progress']))
        await user.click(screen.getByRole('button', { name: 'Undo' }))

        await waitFor(() => expect(sync.outbox).toEqual([]))
        expect(rows().map(nameOf)).toEqual(['To Do', 'In Progress', 'Done'])
        expect(sync.statuses.map((status) => status.id)).toContain('s-done')
        online.mockRestore()
        window.dispatchEvent(new Event('online'))
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(calls).toEqual([])
        expect(screen.queryByText(/Could not finish/)).not.toBeInTheDocument()
    })

    it('withdraws a delete the server refused, instead of making a second status (LKIT-34)', async () => {
        const user = userEvent.setup()
        const { routes, calls } = undoServer({ refuseDelete: true })
        await openApp(SETTINGS, routes)
        await screen.findByLabelText('Name of Done')

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        await waitFor(() => expect(sync.outbox.map((entry) => entry.state)).toEqual(['failed']))
        await user.click(screen.getByRole('button', { name: 'Undo' }))

        await waitFor(() => expect(sync.outbox).toEqual([]))
        expect(sync.statuses.filter((status) => status.name === 'Done').map((status) => status.id)).toEqual(['s-done'])
        expect(calls).toEqual(['delete'])
    })

    it('says so when the status made again is refused, instead of stopping quietly (LKIT-34)', async () => {
        const user = userEvent.setup()
        const { routes, calls } = undoServer({ refuseCreate: true })
        await openApp(SETTINGS, routes)
        await screen.findByLabelText('Name of Done')

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        await waitFor(() => expect(calls).toEqual(['delete']))
        await waitFor(() => expect(sync.outbox).toEqual([]))
        await user.click(screen.getByRole('button', { name: 'Undo' }))

        expect(await screen.findByText('Could not finish undoing the delete of “Done”')).toBeInTheDocument()
        expect(calls).toEqual(['delete', 'create'])
    })

    it('reads the board from the server after making the status again, without waiting for the feed (LKIT-34)', async () => {
        const user = userEvent.setup()
        const { routes, calls } = undoServer()
        await openApp(SETTINGS, routes)
        await screen.findByLabelText('Name of Done')

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        await waitFor(() => expect(calls).toEqual(['delete']))
        await waitFor(() => expect(sync.outbox).toEqual([]))
        await user.click(screen.getByRole('button', { name: 'Undo' }))

        // No board frame arrives: the GET is what shows where the server put it.
        await waitFor(() => expect(calls).toEqual(['delete', 'create', 'delete c-added', 'c-done {"status_ids":["s-done-2"]}']))
        expect(screen.queryByText(/Could not finish/)).not.toBeInTheDocument()
    })

    it('reads again only the boards of the status\'s team (LKIT-34)', async () => {
        const user = userEvent.setup()
        const { routes, calls } = undoServer()
        const otherBoard = { ...BOARD, id: 'b-2', project_id: 'p-2', name: 'Site board', columns: [] }
        const asked: string[] = []
        await openApp(SETTINGS, {
            ...routes,
            'POST /api/v1/teams/list': () => page([TEAM, { ...TEAM, id: 'team-2', name: 'Design', statuses: [] }]),
            'POST /api/v1/projects/list': () => page([PROJECT, { ...PROJECT, id: 'p-2', team_id: 'team-2', name: 'Site', key: 'SIT' }]),
            'POST /api/v1/boards/list': async (request) => page((await bodyOf(request)).project_id === 'p-2' ? [otherBoard] : [BOARD]),
            'GET /api/v1/boards/b-1': () => {
                asked.push('b-1')
                return routes['GET /api/v1/boards/b-1']()
            },
            'GET /api/v1/boards/b-2': () => {
                asked.push('b-2')
                return ok(otherBoard)
            },
        })
        await screen.findByLabelText('Name of Done')
        await waitFor(() => expect(sync.boards.map((board) => board.id).sort()).toEqual(['b-1', 'b-2']))

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        await waitFor(() => expect(calls).toEqual(['delete']))
        await waitFor(() => expect(sync.outbox).toEqual([]))
        await user.click(screen.getByRole('button', { name: 'Undo' }))

        await waitFor(() => expect(calls).toEqual(['delete', 'create', 'delete c-added', 'c-done {"status_ids":["s-done-2"]}']))
        // The board's own save reads b-1 once more; the other team's board is never asked for.
        expect(asked).toContain('b-1')
        expect(asked).not.toContain('b-2')
    })

    it('leaves a board as the server placed the status when the column that showed it is gone (LKIT-34)', async () => {
        const user = userEvent.setup()
        // Someone deleted the emptied Done column before the Undo.
        const without = { ...BOARD, columns: [...BOARD.columns.filter((column) => column.id !== 'c-done'), { id: 'c-added', board_id: 'b-1', name: 'Done', position: 4, is_visible: true, status_ids: ['s-done-2'] }] }
        const { routes, calls } = undoServer({ afterCreate: without })
        await openApp(SETTINGS, routes)
        await screen.findByLabelText('Name of Done')

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        await waitFor(() => expect(calls).toEqual(['delete']))
        await waitFor(() => expect(sync.outbox).toEqual([]))
        await user.click(screen.getByRole('button', { name: 'Undo' }))

        await waitFor(() => expect(rows().map(nameOf)).toEqual(['To Do', 'In Progress', 'Done']))
        await waitFor(() => expect(sync.outbox).toEqual([]))
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(calls).toEqual(['delete', 'create'])
    })

    it('asks first before the server\'s lists have come in, when the tickets held may not be all (LKIT-34)', async () => {
        const user = userEvent.setup()
        await openApp(SETTINGS, listRoutes([]))
        await screen.findByLabelText('Name of Done')
        // A warm start: what is on this device shows, and the lists are still on the wire.
        await stopSync()
        cleanup()
        await openApp(SETTINGS, { ...listRoutes([]), 'POST /api/v1/tickets/list': () => new Promise<Response>(() => {}) })
        await screen.findByLabelText('Name of Done')
        expect(sync.hydrated).toBe(false)

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        expect(await screen.findByRole('dialog', { name: /Delete .Done./ })).toBeInTheDocument()
    })

    it('still asks before deleting a status open tickets use', async () => {
        const user = userEvent.setup()
        await openApp(SETTINGS, listRoutes([ticket({ id: 't-1', status_id: 's-done' })]))
        await screen.findByLabelText('Name of Done')

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        const dialog = await screen.findByRole('dialog', { name: /Delete .Done./ })
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
        expect(rows().map(nameOf)).toEqual(['To Do', 'In Progress', 'Done'])
        expect(screen.getByRole('button', { name: 'Delete Done' })).toHaveFocus()
        expect(screen.queryByText(/Deleted status/)).not.toBeInTheDocument()
    })

    it('says what was deleted and moves the focus to the row beside it, each time (LFW-111)', async () => {
        const user = userEvent.setup()
        const queries: string[] = []
        const gone = (request: Request) => {
            queries.push(new URL(request.url).search)
            return new Response(null, { status: 204 })
        }
        await openApp(SETTINGS, {
            ...listRoutes([]),
            [`DELETE ${BASE}/s-todo`]: gone,
            [`DELETE ${BASE}/s-done`]: gone,
        })
        await screen.findByLabelText('Name of Done')
        const region = within(screen.getByRole('region', { name: 'Statuses' })).getByRole('status')
        expect(region).toBeEmptyDOMElement()

        // The last row: the one before it. The first row: the one after it. Neither is in
        // use, so neither asks (LKIT-34).
        for (const name of ['Done', 'To Do'] as const) {
            screen.getByRole('button', { name: `Delete ${name}` }).focus()
            await user.keyboard('{Enter}')
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

            await waitFor(() => expect(region).toHaveTextContent(`Deleted ${name}.`))
            await waitFor(() => expect(screen.queryByLabelText(`Name of ${name}`)).not.toBeInTheDocument())
            expect(screen.getByRole('button', { name: 'Delete In Progress' })).toHaveFocus()
        }
        expect(rows().map(nameOf)).toEqual(['In Progress'])
        // Archived tickets go to the first status of the same category, else the first.
        await waitFor(() => expect(queries).toEqual(['?move_to=s-todo', '?move_to=s-doing']))
    })

    it('moves the focus to the new status field when the last status goes (LFW-111)', async () => {
        const user = userEvent.setup()
        await openApp(SETTINGS, {
            ...listRoutes([]),
            'POST /api/v1/teams/list': () => page([{ ...TEAM, statuses: [TEAM.statuses[0]] }]),
            [`DELETE ${BASE}/s-todo`]: () => new Response(null, { status: 204 }),
        })
        await user.click(await screen.findByRole('button', { name: 'Delete To Do' }))
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete status' }))

        await waitFor(() => expect(screen.getByLabelText('New status name')).toHaveFocus())
        expect(screen.queryByLabelText('Name of To Do')).not.toBeInTheDocument()
    })
})

// LAM-188: on a phone each status is one line, and its actions live in a ⋯ menu.
describe('on a phone', () => {
    function phone() {
        vi.stubGlobal(
            'matchMedia',
            vi.fn().mockImplementation((query: string) => ({
                matches: true,
                media: query,
                addEventListener: () => {},
                removeEventListener: () => {},
            })),
        )
    }

    it('folds move and delete into a menu per row, and moving from it reorders', async () => {
        phone()
        const user = userEvent.setup()
        let order: unknown
        await openApp(SETTINGS, {
            ...listRoutes(),
            [`POST ${BASE}/reorder`]: async (request) => {
                order = ((await bodyOf(request)) as { status_ids: string[] }).status_ids
                return ok({ ...TEAM, statuses: [TEAM.statuses[1], TEAM.statuses[0], TEAM.statuses[2]].map((s, i) => ({ ...s, position: i + 1 })) })
            },
        })
        await screen.findByLabelText('Name of To Do')
        expect(screen.queryByRole('button', { name: 'Move To Do down' })).not.toBeInTheDocument()

        await user.click(screen.getByRole('button', { name: 'Actions for To Do' }))
        const menu = await screen.findByRole('menu')
        expect(within(menu).getByRole('menuitem', { name: /Move up/ })).toHaveAttribute('aria-disabled', 'true')
        expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument()
        await user.click(within(menu).getByRole('menuitem', { name: 'Move down' }))

        await waitFor(() => expect(order).toEqual(['s-doing', 's-todo', 's-done']))
    })

    it('deletes an unused status from the menu at once, and gives the focus to the next row\'s menu (LFW-111)', async () => {
        phone()
        const user = userEvent.setup()
        await openApp(SETTINGS, { ...listRoutes([]), [`DELETE ${BASE}/s-todo`]: () => new Response(null, { status: 204 }) })
        await screen.findByLabelText('Name of To Do')

        await user.click(screen.getByRole('button', { name: 'Actions for To Do' }))
        await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Delete' }))
        expect(screen.queryByRole('dialog', { name: /Delete .To Do./ })).not.toBeInTheDocument()

        await waitFor(() => expect(rows().map(nameOf)).toEqual(['In Progress', 'Done']))
        await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for In Progress' })).toHaveFocus())
    })

    it('puts a Colour section in the row menu, and choosing a hue sends it', async () => {
        phone()
        const user = userEvent.setup()
        let body: unknown
        await openApp(SETTINGS, {
            ...listRoutes(),
            [`PUT ${BASE}/s-todo`]: async (request) => {
                body = await bodyOf(request)
                return ok({ ...TEAM.statuses[0], color: 'teal' })
            },
        })
        await screen.findByLabelText('Name of To Do')
        expect(screen.queryByLabelText('Colour of To Do')).not.toBeInTheDocument()

        await user.click(screen.getByRole('button', { name: 'Actions for To Do' }))
        const menu = await screen.findByRole('menu')
        expect(within(menu).getAllByRole('menuitemradio', { name: /^Colour / })).toHaveLength(8)
        expect(within(menu).getByRole('menuitemradio', { name: 'Colour Slate' })).toHaveAttribute('aria-checked', 'true')
        await user.click(within(menu).getByRole('menuitemradio', { name: 'Colour Teal' }))

        await waitFor(() => expect(body).toMatchObject({ color: 'teal' }))
    })

    it('puts a Category section in the row menu, and choosing one sends it (LAM-219)', async () => {
        phone()
        const user = userEvent.setup()
        let body: unknown
        await openApp(SETTINGS, {
            ...listRoutes(),
            [`PUT ${BASE}/s-todo`]: async (request) => {
                body = await bodyOf(request)
                return ok({ ...TEAM.statuses[0], category: 'done' })
            },
        })
        await screen.findByLabelText('Name of To Do')
        await user.click(screen.getByRole('button', { name: 'Actions for To Do' }))
        const menu = await screen.findByRole('menu')
        expect(within(menu).getByRole('menuitemradio', { name: 'Category Not started' })).toHaveAttribute('aria-checked', 'true')
        await user.click(within(menu).getByRole('menuitemradio', { name: 'Category Done' }))

        await waitFor(() => expect(body).toMatchObject({ category: 'done' }))
    })

    it('starts the Labels section folded, with its count', async () => {
        phone()
        await openApp(SETTINGS, listRoutes())
        await screen.findByLabelText('Name of To Do')
        const summary = screen.getByRole('heading', { name: 'Labels' }).closest('summary')!
        expect(summary).toHaveTextContent(/Labels\s*\(\d+\)/)
        expect(summary.closest('details')).not.toHaveAttribute('open')
    })
})
