import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { connectSyncToSession, wipeLocalData } from '@/sync'
import { BOARD, listRoutes, TEAM } from '@/sync/testing/harness'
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
const START = {
    version: 3,
    boards: 2,
    differ: 0,
    columns: [column('c1', 'To Do', ['s-todo']), column('c2', 'Doing', ['s-doing', 's-done'])],
}

async function open(routes: Parameters<typeof openApp>[1] = {}, me: object = ME_BODY) {
    await openApp(`/teams/${TEAM.id}/settings`, { ...listRoutes([], [], [BOARD]), [`GET ${PATH}`]: () => ok(START), ...routes }, me)
    return within(await screen.findByRole('region', { name: COLUMN_MESSAGES.heading }))
}
const statusesIn = (name: string) =>
    within(screen.getByRole('list', { name: `Statuses in ${name}` }))
        .getAllByRole('combobox')
        .map((select) => select.closest('.input')!.querySelector('label')!.textContent!.replace('Column for ', ''))

it('edits columns and their statuses, and sends the whole list once, on Save', async () => {
    const user = userEvent.setup()
    const sent: unknown[] = []
    const section = await open({
        [`PUT ${PATH}`]: async (request) => {
            const body = (await bodyOf(request)) as typeof START
            sent.push(body)
            return ok({ ...START, version: 4, columns: body.columns.map((c, i) => ({ ...c, id: c.id ?? `made-${i}` })) })
        },
    })
    const save = await section.findByRole('button', { name: 'Save columns' })
    expect(save).toBeDisabled()
    await waitFor(() => expect(statusesIn('Doing')).toEqual(['In Progress', 'Done']))

    await user.click(section.getByRole('button', { name: 'Move status Done up' }))
    await waitFor(() => expect(statusesIn('Doing')).toEqual(['Done', 'In Progress']))
    expect(section.getByRole('button', { name: 'Move status Done up' })).toBeDisabled()

    const name = section.getByLabelText('Name of column 1')
    await user.clear(name)
    expect(await section.findByText(COLUMN_MESSAGES.blank)).toBeInTheDocument()
    expect(save).toBeDisabled()
    await user.type(name, 'Backlog')

    await user.type(section.getByLabelText('New column name'), 'Shipped')
    await user.click(section.getByRole('button', { name: 'Add column' }))
    await user.selectOptions(section.getByLabelText('Column for Done'), 'Shipped')
    await user.click(section.getByRole('checkbox', { name: 'Show Backlog on boards' }))
    await user.click(section.getByRole('button', { name: 'Move column Shipped up' }))

    expect(sent).toEqual([])
    await user.click(save)
    await waitFor(() =>
        expect(sent).toEqual([
            {
                version: 3,
                columns: [column('c1', 'Backlog', ['s-todo'], false), column(null, 'Shipped', ['s-done']), column('c2', 'Doing', ['s-doing'])],
            },
        ]),
    )
    expect(await section.findByText(COLUMN_MESSAGES.saved)).toBeInTheDocument()
    expect(save).toBeDisabled()
})

it('a deleted column leaves its statuses off the board, and Discard puts it back', async () => {
    const user = userEvent.setup()
    const section = await open()
    await user.click(await section.findByRole('button', { name: 'Delete column Doing' }))
    const none = await section.findByRole('list', { name: COLUMN_MESSAGES.unplaced })
    expect(within(none).getAllByRole('combobox')).toHaveLength(2)
    expect(section.getByText(COLUMN_MESSAGES.unsaved)).toBeInTheDocument()
    await user.click(section.getByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect(statusesIn('Doing')).toEqual(['In Progress', 'Done']))
    expect(section.queryByRole('list', { name: COLUMN_MESSAGES.unplaced })).toBeNull()
})

it('says when the boards differ, and can save the columns as they are', async () => {
    const section = await open({
        [`GET ${PATH}`]: () => ok({ ...START, version: 0, boards: 3, differ: 1, columns: START.columns.map((c) => ({ ...c, id: null })) }),
    })
    expect(await section.findByText(COLUMN_MESSAGES.differ(1, 3))).toBeInTheDocument()
    expect(section.getByRole('button', { name: 'Save columns' })).toBeEnabled()
})

it('when someone else saved first, keeps the edits and offers their columns', async () => {
    const user = userEvent.setup()
    let now = START
    const section = await open({
        [`GET ${PATH}`]: () => ok(now),
        [`PUT ${PATH}`]: () => problem(409, 'team_columns_conflict'),
    })
    await user.click(await section.findByRole('button', { name: 'Move status Done up' }))
    now = { ...START, version: 4, columns: [column('c1', 'Theirs', ['s-todo']), START.columns[1]] }
    await user.click(section.getByRole('button', { name: 'Save columns' }))
    expect(await section.findByText(COLUMN_MESSAGES.clash)).toBeInTheDocument()
    expect(statusesIn('Doing')).toEqual(['Done', 'In Progress'])
    await user.click(section.getByRole('button', { name: 'Load their columns' }))
    await waitFor(() => expect(section.getByLabelText('Name of column 1')).toHaveValue('Theirs'))
    expect(statusesIn('Doing')).toEqual(['In Progress', 'Done'])
})

it('a save that fails keeps the edits and says so', async () => {
    const user = userEvent.setup()
    const section = await open({
        [`PUT ${PATH}`]: () => {
            throw new TypeError('Failed to fetch')
        },
    })
    await user.click(await section.findByRole('button', { name: 'Move status Done up' }))
    await user.click(section.getByRole('button', { name: 'Save columns' }))
    expect(await section.findByText(COLUMN_MESSAGES.saveOffline)).toBeInTheDocument()
    expect(statusesIn('Doing')).toEqual(['Done', 'In Progress'])
})

it('is read-only without team:write', async () => {
    const section = await open({}, { ...ME_BODY, permissions: ALL_PERMISSIONS.filter((permission) => permission !== 'team:write') })
    expect(await section.findByLabelText('Name of column 1')).toHaveAttribute('readonly')
    expect(section.getByLabelText('Column for Done')).toBeDisabled()
    expect(section.getByRole('button', { name: 'Save columns' })).toBeDisabled()
})
