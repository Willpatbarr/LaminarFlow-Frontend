import { screen, waitFor, within } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectSyncToSession, wipeLocalData } from '@/sync'
import { publishGithubFrame } from '@/sync/githubEvents'
import { BOARD, listRoutes, ticket } from '@/sync/testing/harness'
import { openApp } from '@/testing/app'
import { ok, problem } from '@/testing/fetch'

import type { Link, Run, TicketStatus } from './api'
import { ciLook, runLook } from './status'

let disconnect: () => void

beforeEach(() => {
    disconnect = connectSyncToSession()
})

afterEach(async () => {
    disconnect()
    await wipeLocalData()
    vi.unstubAllGlobals()
})

const at = '2026-01-02T03:04:05Z'
const run = (workflow: string, status: string, conclusion: string | null): Run => ({
    workflow,
    status,
    conclusion,
    url: `https://github.com/me/app/actions/runs/${workflow}`,
    updated_at: at,
})
const link = (over: Partial<Link>): Link => ({
    kind: 'pull',
    repo: 'me/app',
    ref: '7',
    title: 'LAM-1 Fix it',
    url: 'https://github.com/me/app/pull/7',
    state: 'open',
    ci: 'none',
    runs: [],
    occurred_at: at,
    ...over,
})
const TICKETS = [ticket({ id: 't-1', title: 'First', status_id: 's-todo' }), ticket({ id: 't-2', title: 'Second', status_id: 's-todo', position: 2048 })]

const changed = (ticketId: string, projectId = 'p-1') =>
    publishGithubFrame({ type: 'ticket.github_updated', ticket_id: ticketId, project_id: projectId, actor_id: 'a', at })

describe('the words for a run', () => {
    it('says what GitHub said, and shows a word it has not met', () => {
        const label = (status: string, conclusion: string | null) => runLook({ status, conclusion }).label
        expect(label('in_progress', null)).toBe('Running')
        expect(label('queued', null)).toBe('Queued')
        expect(label('completed', 'success')).toBe('Passed')
        expect(label('completed', 'failure')).toBe('Failed')
        expect(label('completed', 'timed_out')).toBe('Timed out')
        expect(label('completed', 'some_new_word')).toBe('Some new word')
        expect(ciLook('none')).toBeUndefined()
        expect(ciLook('some_new_word' as never)).toBeUndefined()
    })
})

describe('the ticket page', () => {
    const open = (answer: () => Response) => openApp('/tickets/t-1', { ...listRoutes(TICKETS), 'GET /api/v1/tickets/t-1/github': answer })
    const section = () => screen.findByRole('region', { name: 'GitHub' })

    it('lists the pull request with its runs, the branch without repeating them, and the commits', async () => {
        const runs = [run('check', 'completed', 'success'), run('e2e', 'completed', 'failure')]
        const body: TicketStatus = {
            ci: 'failed',
            links: [
                link({ ci: 'failed', runs }),
                link({ kind: 'branch', ref: 'lam-1-fix', url: 'https://github.com/me/app/tree/lam-1-fix', state: null, ci: 'failed', runs }),
                link({ kind: 'commit', ref: 'abcdef0123', title: 'LAM-1 Fix it\n\nBody', url: 'https://github.com/me/app/commit/abcdef0123', state: null }),
            ],
        }
        await open(() => ok(body))
        const github = await section()
        const pull = within(github).getByRole('link', { name: '#7 LAM-1 Fix it' })
        expect(pull).toHaveAttribute('href', 'https://github.com/me/app/pull/7')
        expect(within(github).getByText('Open')).toBeInTheDocument()
        expect(within(github).getAllByText('CI failed')).toHaveLength(2)
        const listed = within(github).getByRole('list', { name: 'CI runs of #7 LAM-1 Fix it' })
        expect(within(listed).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['checkPassed', 'e2eFailed'])
        expect(within(github).queryByRole('list', { name: 'CI runs of lam-1-fix' })).toBeNull()
        expect(within(github).getByText('1 commit')).toBeInTheDocument()
        expect(within(github).getByText('abcdef0 LAM-1 Fix it')).toBeInTheDocument()
    })

    it('follows the change feed for this ticket only, and keeps what it had when a read fails', async () => {
        let ci: TicketStatus['ci'] = 'running'
        let broken = false
        const answer = vi.fn(() => (broken ? problem(500, 'internal') : ok({ ci, links: [link({ ci })] })))
        await open(answer)
        expect(await within(await section()).findByText('CI running')).toBeInTheDocument()

        const asked = answer.mock.calls.length
        ci = 'passed'
        changed('t-2')
        await new Promise((resolve) => setTimeout(resolve, 350))
        expect(answer).toHaveBeenCalledTimes(asked)

        changed('t-1')
        changed('t-1')
        expect(await screen.findByText('CI passed')).toBeInTheDocument()
        expect(answer).toHaveBeenCalledTimes(asked + 1)

        broken = true
        changed('t-1')
        expect(await screen.findByText(/may be out of date/)).toBeInTheDocument()
        expect(screen.getByText('CI passed')).toBeInTheDocument()
    })

    it('has no section for a ticket with nothing on GitHub', async () => {
        const answer = vi.fn(() => ok({ ci: 'none', links: [] }))
        await open(answer)
        await waitFor(() => expect(answer).toHaveBeenCalled())
        await screen.findByRole('heading', { name: 'Documents' })
        expect(screen.queryByRole('heading', { name: 'GitHub' })).toBeNull()
    })
})

describe('the board', () => {
    it('shows each card its pull request and CI from one request, and follows the feed', async () => {
        let ci = 'running'
        const answer = vi.fn(() =>
            ok({ items: [{ ticket_id: 't-1', ci, pull: { repo: 'me/app', ref: '7', url: 'https://github.com/me/app/pull/7', state: 'open' } }] }),
        )
        await openApp('/boards/b-1', { ...listRoutes(TICKETS, [], [BOARD]), 'GET /api/v1/projects/p-1/github': answer })
        const card = await screen.findByRole('listitem', { name: 'First' })
        expect(await within(card).findByText('#7 open')).toBeInTheDocument()
        expect(within(card).getByText('CI running')).toBeInTheDocument()
        expect(within(screen.getByRole('listitem', { name: 'Second' })).queryByText(/CI/)).toBeNull()
        expect(answer).toHaveBeenCalledTimes(1)

        ci = 'failed'
        changed('t-9', 'p-9')
        changed('t-1')
        changed('t-2')
        expect(await screen.findByText('CI failed')).toBeInTheDocument()
        expect(answer).toHaveBeenCalledTimes(2)
    })
})
