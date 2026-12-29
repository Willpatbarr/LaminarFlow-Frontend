import { screen, waitFor, within } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { connectSyncToSession, wipeLocalData } from '@/sync'
import { listRoutes, TEAM } from '@/sync/testing/harness'
import { ME_BODY, openApp } from '@/testing/app'
import { bodyOf, ok, problem } from '@/testing/fetch'
import { ALL_PERMISSIONS } from '@/testing/permissions'

import { GITHUB_MESSAGES } from './GithubSection'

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

const RULES = `/api/v1/teams/${TEAM.id}/github-rules`
const LOG = `/api/v1/teams/${TEAM.id}/github-log`
const rule = (extra: object = {}) => ({
    trigger: 'pull_opened',
    from: 'earlier',
    from_status_ids: [] as string[],
    closing_only: false,
    repo: '',
    to_status_id: 's-doing' as string | null,
    enabled: true,
    ...extra,
})
const out = (body: object) => ({ ...body, problem: null })
const START = {
    mode: 'test',
    version: 2,
    rules: [out(rule()), out(rule({ trigger: 'pull_merged', to_status_id: 's-done' }))],
    triggers: [
        { name: 'pull_opened', description: 'A pull request opened.' },
        { name: 'pull_merged', description: 'A pull request merged.' },
        { name: 'release_published', description: 'A release went out.' },
    ],
}

async function open(routes: Parameters<typeof openApp>[1] = {}, me: object = ME_BODY) {
    await openApp(
        `/teams/${TEAM.id}/settings`,
        { ...listRoutes(), [`GET ${RULES}`]: () => ok(START), [`GET ${LOG}`]: () => ok({ items: [] }), ...routes },
        me,
    )
    return within(await screen.findByRole('region', { name: GITHUB_MESSAGES.heading }))
}
const row = async (section: Awaited<ReturnType<typeof open>>, n: number) =>
    within(await section.findByRole('listitem', { name: new RegExp(`^Rule ${n}:`) }))

it('edits the rules and the switch, and sends the whole list once, on Save', async () => {
    const user = userEvent.setup()
    const sent: unknown[] = []
    const section = await open({
        [`PUT ${RULES}`]: async (request) => {
            const body = (await bodyOf(request)) as { mode: string; rules: object[] }
            sent.push(body)
            return ok({ ...START, version: 3, mode: body.mode, rules: body.rules.map(out) })
        },
    })
    const first = await row(section, 1)
    const save = section.getByRole('button', { name: 'Save GitHub rules' })
    expect(save).toBeDisabled()

    await user.selectOptions(first.getByLabelText('Move the ticket from'), 'Only statuses I choose')
    expect(await first.findByText(/at least one status/)).toBeInTheDocument()
    await user.click(first.getByRole('checkbox', { name: 'To Do' }))
    await waitFor(() => expect(first.queryByText(/at least one status/)).toBeNull())
    await user.type(first.getByLabelText('Only in this repository (optional)'), 'app')
    expect(save).toBeDisabled()
    await user.type(first.getByLabelText('Only in this repository (optional)'), '/web')
    await user.click(first.getByRole('checkbox', { name: /Only if it says/ }))

    // An event only the server knows about is offered all the same.
    await user.click(section.getByRole('button', { name: 'Add rule' }))
    const third = await row(section, 3)
    await user.selectOptions(third.getByLabelText('When'), 'Release published')
    expect(await third.findByText('A release went out.')).toBeInTheDocument()
    await user.selectOptions(third.getByLabelText('To'), 'Done')
    // The sentence follows the edits.
    expect(await third.findByText('On “Release published”, the ticket moves to Done, unless it is already there or further along.')).toBeInTheDocument()
    await user.click(section.getByRole('button', { name: 'Move rule 3 up' }))
    await user.click((await row(section, 3)).getByRole('checkbox', { name: 'Use rule 3' }))
    await user.click(section.getByRole('radio', { name: 'Live' }))
    expect(await section.findByText(GITHUB_MESSAGES.modes.live)).toBeInTheDocument()

    expect(sent).toEqual([])
    await user.click(save)
    await waitFor(() =>
        expect(sent).toEqual([
            {
                version: 2,
                mode: 'live',
                rules: [
                    rule({ from: 'listed', from_status_ids: ['s-todo'], repo: 'app/web', closing_only: true }),
                    rule({ trigger: 'release_published', to_status_id: 's-done' }),
                    rule({ trigger: 'pull_merged', to_status_id: 's-done', enabled: false }),
                ],
            },
        ]),
    )
    expect(await section.findByText(GITHUB_MESSAGES.saved)).toBeInTheDocument()
    expect(save).toBeDisabled()
})

it('says the first rules are suggestions, and can save them as they are', async () => {
    const section = await open({ [`GET ${RULES}`]: () => ok({ ...START, version: 0 }) })
    expect(await section.findByText(GITHUB_MESSAGES.suggested)).toBeInTheDocument()
    expect(section.getByRole('button', { name: 'Save GitHub rules' })).toBeEnabled()
})

it('asks for a status when the one a rule used was deleted', async () => {
    const section = await open({ [`GET ${RULES}`]: () => ok({ ...START, rules: [out(rule({ to_status_id: null }))] }) })
    const first = await row(section, 1)
    expect(first.getByLabelText('To')).toHaveDisplayValue('Choose a status')
    expect(first.getByText(/choose the status/)).toBeInTheDocument()
})

it('keeps the edits when someone else saved first, and offers their rules', async () => {
    const user = userEvent.setup()
    let now: object = START
    const section = await open({
        [`GET ${RULES}`]: () => ok(now),
        [`PUT ${RULES}`]: () => problem(409, 'github_rules_conflict'),
    })
    await user.click(await section.findByRole('button', { name: 'Delete rule 2' }))
    now = { ...START, version: 3, mode: 'off' }
    await user.click(section.getByRole('button', { name: 'Save GitHub rules' }))
    expect(await section.findByText(GITHUB_MESSAGES.clash)).toBeInTheDocument()
    expect(within(section.getByRole('list', { name: 'GitHub rules' })).getAllByRole('listitem')).toHaveLength(1)
    await user.click(section.getByRole('button', { name: 'Load their rules' }))
    await waitFor(() => expect(section.getByRole('radio', { name: 'Off' })).toBeChecked())
    expect(within(section.getByRole('list', { name: 'GitHub rules' })).getAllByRole('listitem')).toHaveLength(2)
})

it('says which rule the server refused, and Discard puts the saved ones back', async () => {
    const user = userEvent.setup()
    const section = await open({
        [`PUT ${RULES}`]: () => problem(422, 'github_rule_invalid', [{ location: 'body.rules[1].trigger', message: 'trigger is not known' }]),
    })
    await user.click(await section.findByRole('radio', { name: 'Off' }))
    await user.click(section.getByRole('button', { name: 'Save GitHub rules' }))
    expect(await section.findByText('Not saved: rule 2: trigger is not known.')).toBeInTheDocument()
    await user.click(section.getByRole('button', { name: 'Discard rule changes' }))
    await waitFor(() => expect(section.getByRole('radio', { name: 'Test' })).toBeChecked())
})

it('lists what the rules did, linked to the ticket and to GitHub', async () => {
    const entry = {
        id: 'e-1',
        ticket_id: 't-1',
        identifier: 'LAU-7',
        trigger: 'pull_merged',
        repo: 'me/app',
        url: 'https://github.com/me/app/pull/3',
        outcome: 'would_move',
        reason: null,
        from_status: 'In Progress',
        to_status: 'Done',
        occurred_at: '2026-01-01T00:00:00Z',
        handled_at: '2026-01-01T00:00:01Z',
    }
    const section = await open({ [`GET ${LOG}`]: () => ok({ items: [entry] }) })
    const log = within(await section.findByRole('list', { name: 'Recent GitHub activity' }))
    expect(log.getByText(/Would have moved from In Progress to Done/)).toBeInTheDocument()
    expect(log.getByRole('link', { name: 'LAU-7' })).toHaveAttribute('href', '/tickets/t-1')
    expect(log.getByRole('link', { name: 'Pull request merged' })).toHaveAttribute('href', entry.url)
})

it('is read-only without team:write', async () => {
    const section = await open({}, { ...ME_BODY, permissions: ALL_PERMISSIONS.filter((permission) => permission !== 'team:write') })
    const first = await row(section, 1)
    expect(first.getByLabelText('When')).toBeDisabled()
    await userEvent.setup().click(section.getByRole('radio', { name: 'Live' }))
    expect(section.getByRole('radio', { name: 'Test' })).toBeChecked()
    expect(section.getByRole('button', { name: 'Save GitHub rules' })).toBeDisabled()
})
