import { fireEvent, screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, wipeLocalData } from '@/sync'
import { BOARD, listRoutes, ticket } from '@/sync/testing/harness'
import { openApp } from '@/testing/app'
import { bodyOf, ok } from '@/testing/fetch'

// The board against the real store and engine with only fetch stubbed.
let disconnect: () => void

beforeEach(() => {
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

const TICKETS = [
    ticket({ id: 't-1', title: 'First', status_id: 's-todo', position: 1024 }),
    ticket({ id: 't-2', title: 'Second', status_id: 's-todo', position: 2048 }),
    ticket({ id: 't-3', title: 'Third', status_id: 's-doing', position: 1024 }),
]

async function open(extra: Parameters<typeof openApp>[1] = {}) {
    await openApp('/boards/b-1', { ...listRoutes(TICKETS, [], [BOARD]), ...extra })
    return screen.findByRole('heading', { name: 'Launch' })
}

const titles = (column: string) =>
    within(screen.getByRole('region', { name: column })).queryAllByRole('link').map((link) => link.textContent)

describe('the board page', () => {
    it('draws a column per status with its cards in position order', async () => {
        await open()
        await waitFor(() => expect(titles('To Do')).toEqual(['First', 'Second']))
        expect(titles('In Progress')).toEqual(['Third'])
        expect(titles('Done')).toEqual([])
    })

    it('filters on the keystroke: the cards narrow within a tick and the typed text stays', async () => {
        const user = userEvent.setup()
        await open()
        await waitFor(() => expect(titles('To Do')).toEqual(['First', 'Second']))
        await user.type(screen.getByPlaceholderText('Search'), 'Sec')
        // No debounce: well under the old 250 ms wait.
        await waitFor(() => expect(titles('To Do')).toEqual(['Second']), { timeout: 100 })
        expect(screen.getByPlaceholderText('Search')).toHaveValue('Sec')
    })

    it('has the list header: New ticket (C), Save view and Edit statuses, and C opens the dialog (LAM-214)', async () => {
        const user = userEvent.setup()
        await open()
        const button = await screen.findByRole('button', { name: 'New ticket' })
        expect(button).toHaveTextContent('C')
        expect(screen.getByRole('button', { name: 'Save view' })).toBeInTheDocument()
        expect(screen.getByRole('link', { name: 'Edit statuses' })).toBeInTheDocument()
        await user.click(button)
        expect(await screen.findByRole('dialog', { name: /new ticket/i })).toBeInTheDocument()
    })

    it('says so for a board the account does not have', async () => {
        await openApp('/boards/nope', listRoutes(TICKETS, [], [BOARD]))
        expect(await screen.findByRole('heading', { name: 'Board not found' })).toBeInTheDocument()
    })
})

describe('moving a card', () => {
    it('with the keyboard: Space lifts, arrows steer, Space drops - one move, shown at once', async () => {
        const user = userEvent.setup()
        const moves: unknown[] = []
        await open({
            'POST /api/v1/tickets/t-1/move': async (request) => {
                moves.push(await bodyOf(request))
                return ok(ticket({ id: 't-1', title: 'First', status_id: 's-doing', position: 2048, version: 2 }))
            },
        })
        await waitFor(() => expect(titles('To Do')).toEqual(['First', 'Second']))

        const card = within(screen.getByRole('region', { name: 'To Do' })).getByRole('listitem', { name: 'First' })
        card.focus()
        await user.keyboard(' ')
        await user.keyboard('{ArrowRight}')
        await user.keyboard('{ArrowDown}')
        // Steering writes nothing.
        expect(moves).toEqual([])
        await user.keyboard(' ')

        await waitFor(() => expect(titles('In Progress')).toEqual(['Third', 'First']))
        expect(titles('To Do')).toEqual(['Second'])
        await waitFor(() => expect(moves).toEqual([{ status_id: 's-doing', position: 2048 }]))
    })

    it('stays with the cards of its status in a column that holds several', async () => {
        const user = userEvent.setup()
        const moves: unknown[] = []
        const board = {
            ...BOARD,
            columns: [
                { ...BOARD.columns[0], status_ids: ['s-done'] },
                { ...BOARD.columns[1], status_ids: ['s-doing', 's-todo'] },
            ],
        }
        const tickets = [...TICKETS, ticket({ id: 't-4', title: 'Fourth', status_id: 's-doing', position: 5000 }), ticket({ id: 't-5', title: 'Fifth', status_id: 's-done', position: 1 })]
        await openApp('/boards/b-1', {
            ...listRoutes(tickets, [], [board]),
            'POST /api/v1/tickets/t-5/move': async (request) => {
                moves.push(await bodyOf(request))
                return ok(ticket({ id: 't-5', title: 'Fifth', status_id: 's-doing', position: 6024, version: 2 }))
            },
        })
        // In Progress cards first, whatever their positions, because the column lists it first.
        await waitFor(() => expect(titles('In Progress')).toEqual(['Third', 'Fourth', 'First', 'Second']))

        within(screen.getByRole('region', { name: 'To Do' })).getByRole('listitem', { name: 'Fifth' }).focus()
        await user.keyboard(' {ArrowRight}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown} ')
        await waitFor(() => expect(titles('In Progress')).toEqual(['Third', 'Fourth', 'Fifth', 'First', 'Second']))
        await waitFor(() => expect(moves).toEqual([{ status_id: 's-doing', position: 6024 }]))
    })

    it('each arrow key announces where the card is now, and the drop says the same place (LFW-63)', async () => {
        const user = userEvent.setup()
        const moved = ticket({ id: 't-1', title: 'First', status_id: 's-doing', position: 2048, version: 2 })
        await open({ 'POST /api/v1/tickets/t-1/move': () => ok(moved) })
        await waitFor(() => expect(titles('To Do')).toEqual(['First', 'Second']))
        const said = () => document.querySelector('.board > [role="status"]')!.textContent

        within(screen.getByRole('region', { name: 'To Do' })).getByRole('listitem', { name: 'First' }).focus()
        await user.keyboard(' ')
        await waitFor(() => expect(said()).toMatch(/^Picked up First\./))
        for (const [key, place] of [
            ['{ArrowDown}', 'To Do, position 2 of 2'],
            // Already last: it stays, and says so.
            ['{ArrowDown}', 'To Do, position 2 of 2'],
            ['{ArrowUp}', 'To Do, position 1 of 2'],
            ['{ArrowRight}', 'In Progress, position 1 of 2'],
            ['{ArrowDown}', 'In Progress, position 2 of 2'],
            [' ', 'Dropped in In Progress, position 2 of 2.'],
        ]) {
            await user.keyboard(key)
            await waitFor(() => expect(said()).toBe(place))
        }
    })

    it('Escape puts a lifted card back and writes nothing', async () => {
        const user = userEvent.setup()
        const moves: unknown[] = []
        await open({ 'POST /api/v1/tickets/t-1/move': async (r) => (moves.push(await bodyOf(r)), ok(ticket())) })
        await waitFor(() => expect(titles('To Do')).toEqual(['First', 'Second']))

        within(screen.getByRole('region', { name: 'To Do' })).getByRole('listitem', { name: 'First' }).focus()
        await user.keyboard(' {ArrowDown}{Escape}')
        await new Promise((resolve) => setTimeout(resolve, 30))

        expect(moves).toEqual([])
        expect(titles('To Do')).toEqual(['First', 'Second'])
    })

    it('by dragging: nothing is written until the drop, then one move with the column\'s status', async () => {
        const moves: unknown[] = []
        await open({
            'POST /api/v1/tickets/t-2/move': async (request) => {
                moves.push(await bodyOf(request))
                return ok(ticket({ id: 't-2', status_id: 's-done', position: 1024, version: 2 }))
            },
        })
        await waitFor(() => expect(titles('To Do')).toEqual(['First', 'Second']))

        const card = within(screen.getByRole('region', { name: 'To Do' })).getByRole('listitem', { name: 'Second' })
        const done = screen.getByRole('region', { name: 'Done' })
        // A signal written in one event is read by the next one, as in a
        // browser, where each is its own task.
        const next = () => new Promise((resolve) => setTimeout(resolve, 0))
        fireEvent.dragStart(card)
        await next()
        fireEvent.dragOver(done)
        await next()
        fireEvent.dragOver(done)
        await next()
        expect(moves).toEqual([])
        fireEvent.drop(done)

        await waitFor(() => expect(titles('Done')).toEqual(['Second']))
        await waitFor(() => expect(moves).toEqual([{ status_id: 's-done', position: 1024 }]))
    })
})

describe('the card menu (LAM-184)', () => {
    const cardOf = (column: string, title: string) =>
        within(screen.getByRole('region', { name: column })).getByRole('listitem', { name: title })

    it('Move to another column is the same single move a drop writes', async () => {
        const user = userEvent.setup()
        const moves: unknown[] = []
        await open({
            'POST /api/v1/tickets/t-1/move': async (request) => {
                moves.push(await bodyOf(request))
                return ok(ticket({ id: 't-1', title: 'First', status_id: 's-doing', position: 2048, version: 2 }))
            },
        })
        await waitFor(() => expect(titles('To Do')).toEqual(['First', 'Second']))

        await user.click(within(cardOf('To Do', 'First')).getByRole('button', { name: 'Card actions for First' }))
        await user.click(await screen.findByRole('menuitem', { name: 'Move to In Progress' }))

        await waitFor(() => expect(titles('In Progress')).toEqual(['Third', 'First']))
        expect(titles('To Do')).toEqual(['Second'])
        await waitFor(() => expect(moves).toEqual([{ status_id: 's-doing', position: 2048 }]))
    })

    it('Move down and Move up reorder within the column; the ends are disabled', async () => {
        const user = userEvent.setup()
        const moves: unknown[] = []
        await open({
            'POST /api/v1/tickets/t-1/move': async (request) => {
                moves.push(await bodyOf(request))
                return ok(ticket({ id: 't-1', title: 'First', status_id: 's-todo', position: 3072, version: 2 }))
            },
        })
        await waitFor(() => expect(titles('To Do')).toEqual(['First', 'Second']))

        await user.click(within(cardOf('To Do', 'First')).getByRole('button', { name: 'Card actions for First' }))
        expect(await screen.findByRole('menuitem', { name: 'Move up' })).toHaveAttribute('aria-disabled', 'true')
        await user.click(screen.getByRole('menuitem', { name: 'Move down' }))

        await waitFor(() => expect(titles('To Do')).toEqual(['Second', 'First']))
        await waitFor(() => expect(moves).toEqual([{ status_id: 's-todo', position: 3072 }]))
    })
})

describe('the column menu', () => {
    it('renames a column, and hides one and shows it again', async () => {
        const user = userEvent.setup()
        const bodies: unknown[] = []
        // What the server holds as the changes arrive: GET answers with it.
        let server = BOARD
        await open({
            'PUT /api/v1/boards/b-1/columns/c-todo': async (request) => {
                bodies.push(await bodyOf(request))
                server = { ...server, columns: server.columns.map((c) => (c.id === 'c-todo' ? { ...c, name: 'Backlog' } : c)) }
                return ok(server.columns[0])
            },
            'PUT /api/v1/boards/b-1/columns/c-done': async (request) => {
                bodies.push(await bodyOf(request))
                server = { ...server, columns: server.columns.map((c) => (c.id === 'c-done' ? { ...c, is_visible: false } : c)) }
                return ok(server.columns[2])
            },
            'GET /api/v1/boards/b-1': () => ok(server),
        })
        await waitFor(() => expect(titles('To Do')).toEqual(['First', 'Second']))

        await user.click(screen.getByLabelText('Column options for To Do'))
        const name = screen.getByLabelText('Name of column To Do')
        await user.clear(name)
        await user.type(name, 'Backlog')
        await user.tab()
        expect(await screen.findByRole('region', { name: 'Backlog' })).toBeInTheDocument()
        await waitFor(() => expect(bodies).toContainEqual({ name: 'Backlog', is_visible: true }))

        await user.click(screen.getByLabelText('Column options for Done'))
        await user.click(screen.getByLabelText('Hide column Done'))
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Done' })).not.toBeInTheDocument())
        expect(screen.getByRole('button', { name: 'Show column Done' })).toBeInTheDocument()
    })

    it('opens the status editor in a dialog', async () => {
        const user = userEvent.setup()
        await open()
        await user.click(await screen.findByLabelText('Column options for To Do'))
        await user.click(screen.getAllByRole('button', { name: 'Edit statuses…' })[0])
        expect(await screen.findByRole('dialog', { name: 'Statuses' })).toBeInTheDocument()
        expect(screen.getByRole('list', { name: 'Status order' })).toBeInTheDocument()
    })
})

describe('tickets no column shows (LAM-202)', () => {
    const lost = [ticket({ id: 't-9', title: 'Lost', status_id: 's-doing', position: 1024 })]
    const without = {
        ...BOARD,
        columns: [BOARD.columns[0], { ...BOARD.columns[1], status_ids: [] }, BOARD.columns[2]],
    }

    it('says so in a banner, and Map now puts the status in the column picked', async () => {
        const user = userEvent.setup()
        const bodies: unknown[] = []
        await openApp('/boards/b-1', {
            ...listRoutes(lost, [], [without]),
            'PUT /api/v1/boards/b-1/columns/c-doing/statuses': async (request) => {
                bodies.push(await bodyOf(request))
                return ok({ ...BOARD.columns[1] })
            },
        })
        await screen.findByRole('heading', { name: 'Launch' })
        const banner = await screen.findByText(/1 ticket is not on this board/)
        expect(banner).toBeVisible()

        await user.click(screen.getByRole('button', { name: 'Map now' }))
        const dialog = await screen.findByRole('dialog', { name: 'Show these statuses on the board' })
        // Starts on the column of the same category when there is one; here the first column.
        await user.selectOptions(within(dialog).getByLabelText('Column for In Progress'), 'In Progress')
        await user.click(within(dialog).getByRole('button', { name: 'Map statuses' }))

        await waitFor(() => expect(bodies).toEqual([{ status_ids: ['s-doing'] }]))
        await waitFor(() => expect(titles('In Progress')).toEqual(['Lost']))
    })

    it('names and links a ticket with no status, and offers no Map now for it (LFW-91)', async () => {
        const none = ticket({ id: 't-8', title: 'No status', number: 25, status_id: null })
        await openApp('/boards/b-1', listRoutes([none], [], [BOARD]))
        const banner = (await screen.findByText(/1 ticket is not on this board/)).closest<HTMLElement>('.banner')!
        expect(banner).toHaveTextContent(/1 ticket is not on this board because it has no status: \S+-25 No status\.$/)
        expect(within(banner).getByRole('link', { name: /-25 No status$/ })).toHaveAttribute('href', '/tickets/t-8')
        expect(screen.queryByRole('button', { name: 'Map now' })).not.toBeInTheDocument()
    })

    it('keeps Map now for the statuses it can map beside tickets with no status (LFW-91)', async () => {
        const none = ['One', 'Two'].map((title, i) => ticket({ id: `t-none-${i}`, title, number: i + 1, status_id: null }))
        await openApp('/boards/b-1', listRoutes([...lost, ...none], [], [without]))
        const banner = (await screen.findByText(/1 ticket is not on this board: no column holds its status\./)).closest('.banner')!
        expect(banner).toHaveTextContent(/2 tickets are not on this board because they have no status: \S+-1 One, \S+-2 Two\./)
        expect(screen.getByRole('button', { name: 'Map now' })).toBeInTheDocument()
    })

    it('names at most five tickets with no status, then says how many more (LFW-126)', async () => {
        const none = Array.from({ length: 7 }, (_, i) => ticket({ id: `t-none-${i}`, title: `T${i + 1}`, number: i + 1, status_id: null }))
        await openApp('/boards/b-1', listRoutes(none, [], [BOARD]))
        const banner = (await screen.findByText(/7 tickets are not on this board/)).closest<HTMLElement>('.banner')!
        expect(within(banner).getAllByRole('link')).toHaveLength(5)
        expect(banner).toHaveTextContent(/\S+-5 T5, and 2 more\.$/)
    })

    it('the column menu says which statuses the column shows', async () => {
        const user = userEvent.setup()
        await open()
        await user.click(await screen.findByLabelText('Column options for In Progress'))
        expect(await screen.findByText('Shows: In Progress')).toBeInTheDocument()
    })
})
