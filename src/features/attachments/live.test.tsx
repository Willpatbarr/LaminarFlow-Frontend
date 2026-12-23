import { screen, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { connectSyncToSession, sync, wipeLocalData } from '@/sync'
import { FakeWebSocket } from '@/sync/testing/fakeSocket'
import { doc, docBody, listRoutes, ticket } from '@/sync/testing/harness'
import { openApp, startAnonymous } from '@/testing/app'
import { ok } from '@/testing/fetch'

// A teammate's upload or delete shows on an open ticket or document without a
// reload: the server announces attachment.created / attachment.deleted and the
// list asks again (LFW-102). A server that sends neither leaves the list as it was.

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

const file = (id: string, filename: string) => ({
    id,
    filename,
    content_type: 'application/pdf',
    size_bytes: 2048,
    created_by: 'acc-other',
    created_at: '2026-01-01T00:00:00Z',
    url: `/api/v1/attachments/${id}`,
})

function server(initial: ReturnType<typeof file>[]) {
    const state = { files: initial, asked: 0 }
    const routes = {
        ...listRoutes([ticket({ id: 't-1' }), ticket({ id: 't-2' })], [doc({ id: 'd-1' })]),
        'POST /api/v1/attachments/list': () => {
            state.asked++
            return ok({ items: state.files, next_cursor: null })
        },
        'GET /api/v1/tickets/t-1': () => ok({ ...ticket({ id: 't-1' }), archived_at: null, documents: [] }),
        'GET /api/v1/documents/d-1': () => ok({ ...docBody({ id: 'd-1' }), tickets: [] }),
    }
    return { state, routes }
}

async function live() {
    await waitFor(() => expect(sync.connection).toBe('connecting'))
    FakeWebSocket.last.hello()
    await waitFor(() => expect(sync.connection).toBe('live'))
}

it.each([
    { url: '/tickets/t-1', owner: { ticket_id: 't-1' } },
    { url: '/documents/d-1', owner: { document_id: 'd-1' } },
])('$url follows a teammate deleting and adding a file', async ({ url, owner }) => {
    const { state, routes } = server([file('a-1', 'plan.pdf'), file('a-2', 'notes.pdf')])
    await openApp(url, routes)
    await live()
    expect(await screen.findByText('plan.pdf')).toBeInTheDocument()

    state.files = [file('a-2', 'notes.pdf')]
    FakeWebSocket.last.receive({ type: 'attachment.deleted', attachment_id: 'a-1', actor_id: 'acc-other', ...owner, attachment: file('a-1', 'plan.pdf') })
    await waitFor(() => expect(screen.queryByText('plan.pdf')).toBeNull())
    expect(screen.getByText('notes.pdf')).toBeInTheDocument()

    state.files = [file('a-2', 'notes.pdf'), file('a-3', 'later.pdf')]
    FakeWebSocket.last.receive({ type: 'attachment.created', attachment_id: 'a-3', actor_id: 'acc-other', ...owner, attachment: file('a-3', 'later.pdf') })
    expect(await screen.findByText('later.pdf')).toBeInTheDocument()
})

it("does not ask again for another ticket's files", async () => {
    const { state, routes } = server([file('a-1', 'plan.pdf')])
    await openApp('/tickets/t-1', routes)
    await live()
    expect(await screen.findByText('plan.pdf')).toBeInTheDocument()
    const asked = state.asked

    FakeWebSocket.last.receive({ type: 'attachment.created', attachment_id: 'a-9', actor_id: 'acc-other', ticket_id: 't-2', attachment: file('a-9', 'x.pdf') })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(state.asked).toBe(asked)
})

it('asks once for a burst of events, not once per file', async () => {
    const { state, routes } = server([file('a-1', 'plan.pdf')])
    await openApp('/tickets/t-1', routes)
    await live()
    expect(await screen.findByText('plan.pdf')).toBeInTheDocument()
    const asked = state.asked

    state.files = Array.from({ length: 20 }, (_, i) => file(`b-${i}`, `drop-${i}.pdf`))
    for (const f of state.files) {
        FakeWebSocket.last.receive({ type: 'attachment.created', attachment_id: f.id, actor_id: 'acc-other', ticket_id: 't-1', attachment: f })
    }
    expect(await screen.findByText('drop-19.pdf')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(state.asked - asked).toBe(1)
})
