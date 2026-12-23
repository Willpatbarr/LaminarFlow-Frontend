import { screen, waitFor, within } from '@solidjs/testing-library'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { connectSyncToSession, sync, wipeLocalData } from '@/sync'
import { FakeWebSocket } from '@/sync/testing/fakeSocket'
import { deferred, doc, docBody, listRoutes, ticket } from '@/sync/testing/harness'
import { openApp, startAnonymous } from '@/testing/app'
import { ok } from '@/testing/fetch'

// What a page asks the server for directly (attachments, links) is asked for
// again when the connection returns (LFW-72).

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

const file = {
    id: 'a-1',
    filename: 'plan.pdf',
    content_type: 'application/pdf',
    size_bytes: 2048,
    uploaded_by: 'acc-other',
    created_at: '2026-01-01T00:00:00Z',
}

// Answers the page's own requests only while `up`; the synced lists always work.
function flakyServer() {
    const state = { up: false }
    const whenUp = (body: unknown) => () => {
        if (!state.up) throw new TypeError('Failed to fetch')
        return ok(body)
    }
    const routes = {
        ...listRoutes([ticket({ id: 't-1' })], [doc({ id: 'd-1' })]),
        'POST /api/v1/attachments/list': whenUp({ items: [file], next_cursor: null }),
        'GET /api/v1/tickets/t-1': whenUp({
            ...ticket({ id: 't-1' }),
            archived_at: null,
            documents: [{ id: 'd-1', title: 'Design notes', type: 'normal', aspect_type_id: null, archived_at: null }],
        }),
        'GET /api/v1/documents/d-1': whenUp({
            ...docBody({ id: 'd-1' }),
            tickets: [{ id: 't-1', title: 'Write the outbox', archived_at: null }],
        }),
    }
    return { state, routes }
}

it.each([
    { url: '/tickets/t-1', links: 'Documents', link: 'Design notes', problem: 'Could not load the linked documents.' },
    { url: '/documents/d-1', links: 'Tickets', link: 'Write the outbox', problem: 'Could not load the linked tickets.' },
])('$url loads its attachments and links when the connection returns', async ({ url, links, link, problem }) => {
    const { state, routes } = flakyServer()
    await openApp(url, routes)
    await waitFor(() => expect(sync.connection).toBe('connecting'))
    FakeWebSocket.last.hello()
    window.dispatchEvent(new Event('offline'))
    await screen.findByText(/Could not load the attachments/)
    await screen.findByText(problem)

    state.up = true
    window.dispatchEvent(new Event('online'))
    FakeWebSocket.last.hello()

    expect(await screen.findByText('plan.pdf')).toBeInTheDocument()
    const section = within(screen.getByRole('region', { name: links }))
    expect(await section.findByRole('link', { name: link })).toBeInTheDocument()
    expect(screen.queryByText(/Could not load the/)).toBeNull()
})

it('does not ask a second time when the feed goes live while the page\'s first load is on the wire (LFW-126)', async () => {
    const asked: string[] = []
    const attachments = deferred<void>()
    const links = deferred<void>()
    const routes = {
        ...listRoutes([ticket({ id: 't-1' })]),
        'POST /api/v1/attachments/list': () => {
            asked.push('attachments')
            return attachments.promise.then(() => ok({ items: [file], next_cursor: null }))
        },
        'GET /api/v1/tickets/t-1': () => {
            asked.push('links')
            return links.promise.then(() => ok({ ...ticket({ id: 't-1' }), archived_at: null, documents: [] }))
        },
    }
    await openApp('/tickets/t-1', routes)
    await waitFor(() => expect(sync.connection).toBe('connecting'))
    await waitFor(() => expect(asked.toSorted()).toEqual(['attachments', 'links']))

    // A fresh page load: the feed goes live while the page's own first requests are out.
    FakeWebSocket.last.hello()
    await waitFor(() => expect(sync.connection).toBe('live'))
    attachments.resolve()
    links.resolve()
    expect(await screen.findByText('plan.pdf')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(asked.toSorted()).toEqual(['attachments', 'links'])
})

it('still asks again on a reconnect for a page opened while the feed was already live (LFW-126)', async () => {
    const asked: string[] = []
    const attachments = deferred<void>()
    const routes = {
        ...listRoutes([ticket({ id: 't-1' })]),
        'POST /api/v1/attachments/list': () => {
            asked.push('attachments')
            return attachments.promise.then(() => ok({ items: [file], next_cursor: null }))
        },
        'GET /api/v1/tickets/t-1': () => ok({ ...ticket({ id: 't-1' }), archived_at: null, documents: [] }),
    }
    const history = await openApp('/tickets', routes)
    await waitFor(() => expect(sync.connection).toBe('connecting'))
    FakeWebSocket.last.hello()
    await waitFor(() => expect(sync.connection).toBe('live'))

    // Opened while live; its first request is still out when the feed drops and comes back.
    history.set({ value: '/tickets/t-1' })
    await waitFor(() => expect(asked).toEqual(['attachments']))
    window.dispatchEvent(new Event('offline'))
    await waitFor(() => expect(sync.connection).not.toBe('live'))
    window.dispatchEvent(new Event('online'))
    FakeWebSocket.last.hello()
    await waitFor(() => expect(sync.connection).toBe('live'))

    await waitFor(() => expect(asked).toEqual(['attachments', 'attachments']))
    attachments.resolve()
    expect(await screen.findByText('plan.pdf')).toBeInTheDocument()
})
