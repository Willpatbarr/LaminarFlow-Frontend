import { fireEvent, screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { connectSyncToSession, wipeLocalData } from '@/sync'
import { BOARD, listRoutes, TEAM, ticket } from '@/sync/testing/harness'
import { ME_BODY, openApp } from '@/testing/app'
import { bodyOf, ok, problem } from '@/testing/fetch'
import { ALL_PERMISSIONS } from '@/testing/permissions'

import { COLUMN_MESSAGES } from './BoardColumnsSection'

// The section on its team-settings page, with only fetch stubbed.
let disconnect: () => void

beforeEach(() => {
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

const PATH = `/api/v1/teams/${TEAM.id}/board-columns`
const column = (id: string | null, name: string, status_ids: string[], is_visible = true) => ({ id, name, is_visible, status_ids })
type Column = ReturnType<typeof column>
const START = {
    version: 3,
    boards: 2,
    differ: 0,
    columns: [column('c1', 'To Do', ['s-todo']), column('c2', 'Doing', ['s-doing', 's-done'])] as Column[],
}

async function open(routes: Parameters<typeof openApp>[1] = {}, me: object = ME_BODY) {
    await openApp(`/teams/${TEAM.id}/settings`, { ...listRoutes([], [], [BOARD]), [`GET ${PATH}`]: () => ok(START), ...routes }, me)
    return within(await screen.findByRole('region', { name: COLUMN_MESSAGES.heading }))
}

/** A server that keeps what is saved, with what was sent to it. */
function server(start = START) {
    const state = { now: start, sent: [] as { version: number; columns: Column[] }[] }
    return {
        state,
        routes: {
            [`GET ${PATH}`]: () => ok(state.now),
            [`PUT ${PATH}`]: async (request: Request) => {
                const body = (await bodyOf(request)) as { version: number; columns: Column[] }
                if (body.version !== state.now.version) return problem(409, 'team_columns_conflict')
                state.sent.push(body)
                state.now = {
                    ...state.now,
                    version: body.version + 1,
                    differ: 0,
                    columns: body.columns.map((one, index) => ({ ...one, id: one.id ?? `made-${body.version}-${index}` })),
                }
                return ok(state.now)
            },
        },
    }
}

const shown = () =>
    within(screen.getByRole('list', { name: 'Columns' }))
        .getAllByRole('heading')
        .map((heading) => [heading.textContent, cardsIn(heading.textContent!)])
const cardsIn = (name: string) =>
    within(screen.getByRole('list', { name: `Statuses in ${name}` }))
        .queryAllByRole('button', { name: /^Edit status/ })
        .map((card) => card.getAttribute('aria-label')!.replace('Edit status ', ''))
const card = (name: string) => screen.getByRole('button', { name: `Edit status ${name}` })
async function menu(user: ReturnType<typeof userEvent.setup>, column: string, item: string) {
    await user.click(screen.getByRole('button', { name: `Actions for column ${column}` }))
    await user.click(await screen.findByRole('menuitem', { name: item }))
}
async function drag(from: HTMLElement, to: HTMLElement) {
    fireEvent.dragStart(from)
    await new Promise((resolve) => setTimeout(resolve)) // the pick-up is drawn before the drop
    fireEvent.drop(to)
}
const ready = () => waitFor(() => expect(shown()).toEqual([['To Do', ['To Do']], ['Doing', ['In Progress', 'Done']]]))

it('draws the columns with a card for each status, and saves a card dragged to another at once', async () => {
    const { state, routes } = server()
    const section = await open(routes)
    await ready()

    await drag(card('Done'), card('To Do').closest('li')!)
    await waitFor(() => expect(shown()).toEqual([['To Do', ['Done', 'To Do']], ['Doing', ['In Progress']]]))
    await waitFor(() => expect(state.sent).toEqual([{ version: 3, columns: [column('c1', 'To Do', ['s-done', 's-todo']), column('c2', 'Doing', ['s-doing'])] }]))
    expect(await section.findByText(COLUMN_MESSAGES.saved)).toBeInTheDocument()

    // On the column itself, not on a card: the end of it.
    await drag(card('Done'), screen.getByRole('listitem', { name: 'Doing' }))
    await waitFor(() => expect(state.now.columns[1].status_ids).toEqual(['s-doing', 's-done']))

    // A column, by its header.
    await drag(screen.getByRole('heading', { name: 'Doing' }), screen.getByRole('listitem', { name: 'To Do' }))
    await waitFor(() => expect(state.now.columns.map((one) => one.name)).toEqual(['Doing', 'To Do']))
})

it('adds, renames, moves and hides columns', async () => {
    const user = userEvent.setup()
    const { state, routes } = server()
    const section = await open(routes)
    await ready()

    await user.click(section.getByRole('button', { name: 'Add column' }))
    let dialog = within(await screen.findByRole('dialog', { name: 'Add a column' }))
    await user.click(dialog.getByRole('button', { name: 'Add column' }))
    expect(dialog.getByText('Enter a name.')).toBeInTheDocument()
    await user.type(dialog.getByLabelText('Column name'), 'Shipped')
    await user.click(dialog.getByRole('button', { name: 'Add column' }))
    await waitFor(() => expect(state.now.columns.map((one) => one.name)).toEqual(['To Do', 'Doing', 'Shipped']))

    await menu(user, 'Shipped', 'Move left')
    await waitFor(() => expect(state.now.columns.map((one) => one.name)).toEqual(['To Do', 'Shipped', 'Doing']))
    await menu(user, 'Shipped', 'Rename…')
    dialog = within(await screen.findByRole('dialog', { name: 'Rename “Shipped”' }))
    await user.clear(dialog.getByLabelText('Column name'))
    await user.type(dialog.getByLabelText('Column name'), 'Released{Enter}')
    await menu(user, 'To Do', 'Hide on boards')
    await waitFor(() => expect(state.now.columns.map((one) => [one.name, one.is_visible])).toEqual([['To Do', false], ['Released', true], ['Doing', true]]))
})

it('a deleted column gives its statuses to the one picked, and the last cannot be deleted', async () => {
    const user = userEvent.setup()
    const { state, routes } = server()
    await open(routes)
    await ready()

    await menu(user, 'Doing', 'Delete')
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete “Doing”' }))
    expect(dialog.getByText(/Its 2 statuses move to the column you pick/)).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Delete column' }))
    await waitFor(() => expect(state.now.columns).toEqual([column('c1', 'To Do', ['s-todo', 's-doing', 's-done'])]))

    await user.click(screen.getByRole('button', { name: 'Actions for column To Do' }))
    expect(await screen.findByRole('menuitem', { name: /^Delete/ })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText(COLUMN_MESSAGES.lastColumn)).toBeInTheDocument()
})

it('adds a status to the first column unless another is picked', async () => {
    const user = userEvent.setup()
    const { state, routes } = server()
    let made: unknown
    const section = await open({
        ...routes,
        [`POST /api/v1/teams/${TEAM.id}/statuses`]: async (request) => {
            made = await bodyOf(request)
            // As the server does: the end of the first column.
            state.now = { ...state.now, version: 4, columns: [column('c1', 'To Do', ['s-todo', 's-new']), state.now.columns[1]] }
            return ok({ id: 's-new', name: 'Review', color: 'violet', position: 4, category: 'in_progress' })
        },
    })
    await ready()

    await user.click(section.getByRole('button', { name: 'Add status' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Add a status' }))
    expect(dialog.getByLabelText('Column')).toHaveDisplayValue('To Do')
    await user.type(dialog.getByLabelText('Status name'), 'Review')
    await user.selectOptions(dialog.getByLabelText('Type'), 'In progress')
    await user.selectOptions(dialog.getByLabelText('Colour'), 'Violet')
    await user.selectOptions(dialog.getByLabelText('Column'), 'Doing')
    await user.selectOptions(dialog.getByLabelText('Place in the column'), '2 of 3')
    await user.click(dialog.getByRole('button', { name: 'Add status' }))

    await waitFor(() => expect(made).toEqual({ name: 'Review', color: 'violet', category: 'in_progress', position: 4 }))
    await waitFor(() => expect(state.now.columns.map((one) => one.status_ids)).toEqual([['s-todo'], ['s-doing', 's-new', 's-done']]))
    await waitFor(() => expect(cardsIn('Doing')).toEqual(['In Progress', 'Review', 'Done']))
})

it('edits a status and where it is from its card, and renames the column named after it', async () => {
    const user = userEvent.setup()
    const { state, routes } = server()
    let body: unknown
    await open({
        ...routes,
        [`PUT /api/v1/teams/${TEAM.id}/statuses/s-todo`]: async (request) => {
            body = await bodyOf(request)
            return ok({ ...TEAM.statuses[0], name: 'Backlog', color: 'teal' })
        },
    })
    await ready()

    card('To Do').focus()
    await user.keyboard('{Enter}')
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit “To Do”' }))
    await user.clear(dialog.getByLabelText('Status name'))
    await user.type(dialog.getByLabelText('Status name'), 'Backlog')
    await user.selectOptions(dialog.getByLabelText('Colour'), 'Teal')
    await user.click(dialog.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(body).toMatchObject({ name: 'Backlog', color: 'teal' }))
    await waitFor(() => expect(state.now.columns[0]).toEqual(column('c1', 'Backlog', ['s-todo'])))
})

it('deletes a status from its card, asking where its tickets go', async () => {
    const user = userEvent.setup()
    let query = ''
    await open({
        ...listRoutes([ticket({ id: 't-1', status_id: 's-doing' })], [], [BOARD]),
        ...server().routes,
        [`DELETE /api/v1/teams/${TEAM.id}/statuses/s-doing`]: (request) => {
            query = new URL(request.url).search
            return new Response(null, { status: 204 })
        },
    })
    await ready()
    await user.click(card('In Progress'))
    await user.click(await screen.findByRole('button', { name: 'Delete status' }))
    const dialog = within(await screen.findByRole('dialog', { name: /Delete .In Progress./ }))
    await user.selectOptions(dialog.getByLabelText('Move tickets to'), 'Done')
    await user.click(dialog.getByRole('button', { name: 'Delete status' }))
    await waitFor(() => expect(query).toBe('?move_to=s-done'))
    await waitFor(() => expect(cardsIn('Doing')).toEqual(['Done']))
})

it('draws a status no column holds in the first', async () => {
    await open(server({ ...START, columns: [column('c1', 'To Do', ['s-todo'], false), column('c2', 'Doing', ['s-doing'])] }).routes)
    await waitFor(() => expect(cardsIn('Doing')).toEqual(['In Progress', 'Done']))
})

it('while the boards differ, changes no column until they are given the same ones', async () => {
    const user = userEvent.setup()
    const { state, routes } = server({ ...START, version: 0, boards: 3, differ: 1, columns: START.columns.map((one) => ({ ...one, id: null })) })
    const section = await open(routes)
    expect(await section.findByText(COLUMN_MESSAGES.differ(1, 3))).toBeInTheDocument()
    expect(section.getByRole('button', { name: 'Add column' })).toBeDisabled()
    expect(section.queryByRole('button', { name: 'Actions for column Doing' })).toBeNull()
    await drag(card('Done'), card('To Do').closest('li')!)
    expect(state.sent).toEqual([])

    await user.click(section.getByRole('button', { name: COLUMN_MESSAGES.adopt }))
    await waitFor(() => expect(state.now.version).toBe(1))
    expect(state.now.columns.map((one) => one.status_ids)).toEqual([['s-todo'], ['s-doing', 's-done']])
    // The columns are still themselves once they have ids.
    await menu(user, 'Doing', 'Move left')
    await waitFor(() => expect(state.now.columns.map((one) => one.name)).toEqual(['Doing', 'To Do']))
})

it('makes a change again on what someone else saved, unless it no longer fits', async () => {
    const user = userEvent.setup()
    const { state, routes } = server()
    const section = await open(routes)
    await ready()
    state.now = { ...START, version: 9, columns: [column('c1', 'Theirs', ['s-todo']), START.columns[1]] }
    await menu(user, 'Doing', 'Hide on boards')
    await waitFor(() => expect(state.sent).toEqual([{ version: 9, columns: [column('c1', 'Theirs', ['s-todo']), column('c2', 'Doing', ['s-doing', 's-done'], false)] }]))
    expect(shown()[0]).toEqual(['Theirs', ['To Do']])

    // The column is gone.
    state.now = { ...state.now, version: 20, columns: [column('c1', 'Theirs', ['s-todo', 's-doing', 's-done'])] }
    await menu(user, 'Doing', 'Show on boards')
    expect(await section.findByText(COLUMN_MESSAGES.moved)).toBeInTheDocument()
    expect(shown()).toEqual([['Theirs', ['To Do', 'In Progress', 'Done']]])
    expect(state.sent).toHaveLength(1)
})

it('a save that fails puts the columns back and says so', async () => {
    const user = userEvent.setup()
    const section = await open({
        [`PUT ${PATH}`]: () => {
            throw new TypeError('Failed to fetch')
        },
    })
    await ready()
    await menu(user, 'Doing', 'Move left')
    expect(await section.findByText(COLUMN_MESSAGES.saveOffline)).toBeInTheDocument()
    expect(shown().map(([name]) => name)).toEqual(['To Do', 'Doing'])
})

it('is read-only without team:write', async () => {
    const section = await open({}, { ...ME_BODY, permissions: ALL_PERMISSIONS.filter((permission) => permission !== 'team:write') })
    expect(await section.findByRole('button', { name: 'Add status' })).toBeDisabled()
    expect(section.getByRole('button', { name: 'Add column' })).toBeDisabled()
    expect(section.getByRole('heading', { name: 'Doing' })).toBeInTheDocument()
    expect(section.queryByRole('button', { name: /^(Edit status|Actions for)/ })).toBeNull()
})
