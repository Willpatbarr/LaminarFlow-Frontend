import { afterEach, describe, expect, it, vi } from 'vitest'

import { ok, stubFetch } from '@/testing/fetch'

import { BOARD, doc, listRoutes, page, PROJECT, startEngine, ticket } from './testing/harness'

// `project.deleted` (LFS-86): the server deletes the project's tickets, comments, epics, sprints,
// milestones, boards, folders and saved views with it and announces none of them; its documents
// move to the team. The engine drops the same rows, and whatever was queued for them.

afterEach(() => {
    vi.unstubAllGlobals()
})

const stamp = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
const OTHER = { id: 'p-2', team_id: 'team-1', name: 'Other', board_id: null, columns: [] }
const view = (id: string, extra: object) => ({
    id,
    team_id: 'team-1',
    project_id: null,
    board_id: null,
    layout: 'list',
    name: id,
    is_shared: false,
    owner_account_id: 'acc-me',
    config: {},
    ...stamp,
    ...extra,
})
const comment = (id: string, ticketId: string) => ({
    id,
    ticket_id: ticketId,
    document_id: null,
    author_id: 'acc-1',
    body: id,
    field_id: null,
    region_start: null,
    region_end: null,
    review_status: null,
    ...stamp,
})

const DELETED = {
    type: 'project.deleted',
    actor_id: 'acc-other',
    at: '2026-01-02T00:00:00Z',
    project_id: 'p-1',
    team_id: 'team-1',
    project: PROJECT,
}

async function started(extra: Parameters<typeof stubFetch>[0] = {}) {
    stubFetch({
        ...listRoutes(
            [ticket({ id: 't-1' }), ticket({ id: 't-2', project_id: 'p-2' })],
            [doc({ id: 'd-1', folder_id: 'f-1' }), doc({ id: 'd-2', project_id: 'p-2' })],
            [BOARD],
            {
                epics: [{ id: 'e-1', project_id: 'p-1', name: 'E', description: '', ...stamp }],
                sprints: [{ id: 'sp-1', project_id: 'p-1', name: 'S', start_date: null, end_date: null, ...stamp }],
                milestones: [{ id: 'm-1', project_id: 'p-1', name: 'M', description: '', target_date: null, ...stamp }],
                folders: [{ id: 'f-1', project_id: 'p-1', parent_id: null, name: 'Specs', ...stamp }],
                comments: [comment('c-1', 't-1'), comment('c-2', 't-2')],
                savedViews: [
                    view('sv-project', { project_id: 'p-1' }),
                    view('sv-board', { layout: 'board', board_id: 'b-1' }),
                    view('sv-team', {}),
                    view('sv-other', { project_id: 'p-2' }),
                ],
            },
        ),
        'POST /api/v1/projects/list': () => page([PROJECT, OTHER]),
        ...extra,
    })
    return startEngine()
}

describe('project.deleted (LFS-86)', () => {
    it('drops the project and everything the server deleted with it, and moves its documents to the team', async () => {
        const { engine, db } = await started()

        expect(await engine.applyRemote(DELETED)).toBe(true)
        await engine.idle()
        const after = await db.snapshot()

        expect(after.projects.map((p) => p.id)).toEqual(['p-2'])
        expect(after.tickets.map((t) => t.id)).toEqual(['t-2'])
        expect(after.comments.map((c) => c.id)).toEqual(['c-2'])
        expect(after.epics).toEqual([])
        expect(after.sprints).toEqual([])
        expect(after.milestones).toEqual([])
        expect(after.boards).toEqual([])
        expect(after.folders).toEqual([])
        expect(after.savedViews.map((v) => v.id).toSorted()).toEqual(['sv-other', 'sv-team'])
        const docs = Object.fromEntries(after.documents.map((d) => [d.id, d]))
        expect(docs['d-1']).toMatchObject({ team_id: 'team-1', project_id: null, folder_id: null })
        expect(docs['d-2']).toMatchObject({ project_id: 'p-2' })
        // The server copies went too: a later frame or discard has nothing to go back to.
        const servers = await db.write(async (tx) => ({
            tickets: await tx.serverTickets.all(),
            boards: await tx.serverBoards.all(),
            views: await tx.entity('saved_view').server.all(),
        }))
        expect(servers.tickets.map((t) => t.id)).toEqual(['t-2'])
        expect(servers.boards).toEqual([])
        expect(servers.views.map((v) => v.id).toSorted()).toEqual(['sv-other', 'sv-team'])
    })

    it('drops what was queued for the deleted rows, moves a queued document edit with its document, and keeps the rest', async () => {
        const sent: string[] = []
        const { engine, db, net } = await started({
            'PUT /api/v1/tickets/t-2': () => {
                sent.push('PUT t-2')
                return ok({ ...ticket({ id: 't-2', project_id: 'p-2', version: 2, title: 'kept' }) })
            },
            'PUT /api/v1/tickets/t-1': () => {
                sent.push('PUT t-1')
                return ok(ticket({ id: 't-1', version: 2 }))
            },
            'PUT /api/v1/documents/d-1': () => {
                sent.push('PUT d-1')
                return ok({ ...doc({ id: 'd-1', project_id: null, team_id: 'team-1', version: 2, title: 'moved' }) })
            },
        })
        net.goOffline()
        await engine.updateTicket('t-1', { title: 'gone' })
        await engine.updateTicket('t-2', { title: 'kept' })
        await engine.create('ticket', { ...ticket({ title: 'new' }), project_id: 'p-1' } as never)
        await engine.create('comment', { ticket_id: 't-1', document_id: null, body: 'hi' } as never)
        await engine.create('epic', { project_id: 'p-1', name: 'New epic', description: '' } as never)
        await engine.updateDocument('d-1', { title: 'moved' })
        expect((await db.snapshot()).outbox).toHaveLength(6)

        await engine.applyRemote(DELETED)
        await engine.idle()
        const outbox = (await db.snapshot()).outbox
        expect(outbox.map((e) => [e.entity, e.entity_id]).toSorted()).toEqual([
            ['document', 'd-1'],
            ['ticket', 't-2'],
        ])
        const docEdit = outbox.find((e) => e.entity === 'document')!
        expect(docEdit.payload).toMatchObject({ title: 'moved', project_id: null, folder_id: null })
        expect(docEdit.payload).not.toHaveProperty('team_id')

        net.goOnline()
        await engine.idle()
        expect(sent.toSorted()).toEqual(['PUT d-1', 'PUT t-2'])
        expect((await db.snapshot()).outbox).toEqual([])
    })

    it('does not bring back a deleted ticket with an edit of it the server sent first', async () => {
        const { engine, db } = await started()
        const edit = engine.applyRemote({
            type: 'ticket.updated',
            actor_id: 'acc-other',
            at: '2026-01-02T00:00:00Z',
            ticket_id: 't-1',
            version: 2,
            ticket: { ...ticket({ id: 't-1', version: 2, title: 'last edit' }), ...stamp },
        })
        const gone = engine.applyRemote(DELETED)
        await Promise.all([edit, gone])
        await engine.idle()
        expect((await db.snapshot()).tickets.map((t) => t.id)).toEqual(['t-2'])
    })

    it('still drops the rows of a project whose own row is already gone, moving its documents to the frame\'s team', async () => {
        const { engine, db } = await started()
        await db.write((tx) => tx.projects.delete('p-1'))

        expect(await engine.applyRemote(DELETED)).toBe(true)
        const after = await db.snapshot()
        expect(after.tickets.map((t) => t.id)).toEqual(['t-2'])
        expect(after.documents.find((d) => d.id === 'd-1')).toMatchObject({ team_id: 'team-1', project_id: null })
    })

    it('ignores a project it does not hold', async () => {
        const { engine, db } = await started()
        expect(await engine.applyRemote({ ...DELETED, project_id: 'p-unknown' })).toBe(false)
        expect((await db.snapshot()).projects).toHaveLength(2)
    })
})
