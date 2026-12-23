import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, wipeLocalData } from '@/sync'
import { BOARD, listRoutes, page, TEAM, ticket } from '@/sync/testing/harness'
import { openApp, ME_BODY } from '@/testing/app'
import { bodyOf, ok } from '@/testing/fetch'
import { ALL_PERMISSIONS } from '@/testing/permissions'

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

const rows = () => within(screen.getByRole('list', { name: 'Status order' })).getAllByRole('listitem')
const nameOf = (row: HTMLElement) => (within(row).getByRole('textbox') as HTMLInputElement).value

describe('reorderedIds', () => {
    it('moves one id to a place and keeps the rest in order', () => {
        expect(reorderedIds(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b'])
        expect(reorderedIds(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'c', 'a'])
        expect(reorderedIds(['a', 'b', 'c'], 'b', 9)).toEqual(['a', 'c', 'b'])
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

    // LFW-111: a status cannot be brought back, so even an unused one is asked about.
    it('asks before deleting a status no open ticket uses, and Cancel keeps it', async () => {
        const user = userEvent.setup()
        await openApp(SETTINGS, listRoutes([]))
        await screen.findByLabelText('Name of Done')

        await user.click(screen.getByRole('button', { name: 'Delete Done' }))
        const dialog = await screen.findByRole('dialog', { name: /Delete .Done./ })
        expect(dialog).toHaveTextContent('No open ticket uses this status')
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
        expect(rows().map(nameOf)).toEqual(['To Do', 'In Progress', 'Done'])
        expect(screen.getByRole('button', { name: 'Delete Done' })).toHaveFocus()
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

        // The last row: the one before it. The first row: the one after it.
        for (const [name, target] of [['Done', 'In Progress'], ['To Do', 'In Progress']] as const) {
            screen.getByRole('button', { name: `Delete ${name}` }).focus()
            await user.keyboard('{Enter}')
            const dialog = await screen.findByRole('dialog', { name: new RegExp(`Delete .${name}.`) })
            await user.selectOptions(within(dialog).getByLabelText('Move tickets to'), target)
            await user.click(within(dialog).getByRole('button', { name: 'Delete status' }))

            await waitFor(() => expect(region).toHaveTextContent(`Deleted ${name}.`))
            await waitFor(() => expect(screen.queryByLabelText(`Name of ${name}`)).not.toBeInTheDocument())
            expect(screen.getByRole('button', { name: 'Delete In Progress' })).toHaveFocus()
        }
        expect(rows().map(nameOf)).toEqual(['In Progress'])
        await waitFor(() => expect(queries).toEqual(['?move_to=s-doing', '?move_to=s-doing']))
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

    it('asks before a delete from the menu, and gives the focus to the next row\'s menu (LFW-111)', async () => {
        phone()
        const user = userEvent.setup()
        await openApp(SETTINGS, { ...listRoutes([]), [`DELETE ${BASE}/s-todo`]: () => new Response(null, { status: 204 }) })
        await screen.findByLabelText('Name of To Do')

        await user.click(screen.getByRole('button', { name: 'Actions for To Do' }))
        await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Delete' }))
        const dialog = await screen.findByRole('dialog', { name: /Delete .To Do./ })
        await user.click(within(dialog).getByRole('button', { name: 'Delete status' }))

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
