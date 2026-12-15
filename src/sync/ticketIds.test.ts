import { afterEach, describe, expect, it, vi } from 'vitest'

import { ok, problem, stubFetch } from '@/testing/fetch'

import { deferred, listRoutes, page, PROJECT, startEngine, ticket } from './testing/harness'
import { identifierOf, type Project } from './types'

// Ticket ids (LAU-7): the project's key and the ticket's number, both kept on
// disk, put together when shown.

afterEach(() => {
    vi.unstubAllGlobals()
})

const FIELDS = { title: 'New', description: '', status_id: 's-todo', assignee_id: null, project_id: 'p-1' }

describe('identifierOf', () => {
    const projects: Project[] = [
        { id: 'p-1', team_id: 'team-1', name: 'Launch', key: 'LAU' },
        { id: 'p-2', team_id: 'team-1', name: 'Old', key: null },
    ]

    it('is the key, a hyphen and the number', () => {
        expect(identifierOf({ project_id: 'p-1', number: 7 }, projects)).toBe('LAU-7')
    })

    it('is null for a ticket not numbered yet, a row stored before ids were kept, or a project with no key', () => {
        expect(identifierOf({ project_id: 'p-1', number: null }, projects)).toBeNull()
        expect(identifierOf({ project_id: 'p-1' } as never, projects)).toBeNull()
        expect(identifierOf({ project_id: 'p-2', number: 3 }, projects)).toBeNull()
        expect(identifierOf({ project_id: 'p-9', number: 3 }, projects)).toBeNull()
    })
})

describe('ticket ids in the local database', () => {
    it('keeps the number and the project key a hydration brings', async () => {
        stubFetch(listRoutes([ticket({ number: 7 })]))
        const { db } = await startEngine()
        const snapshot = await db.snapshot()
        expect(snapshot.tickets[0].number).toBe(7)
        expect(snapshot.projects[0].key).toBe('LAU')
        expect(identifierOf(snapshot.tickets[0], snapshot.projects)).toBe('LAU-7')
    })

    it('has no number for a ticket made offline until the server answers with one', async () => {
        const answer = deferred()
        stubFetch({ ...listRoutes(), 'POST /api/v1/tickets': () => answer.promise })
        const { engine, db } = await startEngine()

        const made = await engine.createTicket(FIELDS)
        expect(made.number).toBeNull()
        const before = await db.snapshot()
        expect(identifierOf(before.tickets[0], before.projects)).toBeNull()

        answer.resolve(ok(ticket({ id: 't-9', title: 'New', number: 12 })))
        await engine.idle()
        const after = await db.snapshot()
        expect(after.tickets).toMatchObject([{ id: 't-9', number: 12 }])
        expect(identifierOf(after.tickets[0], after.projects)).toBe('LAU-12')
    })

    it('gives a row stored before ids were kept its number on the next hydration, keeping its unsent edit', async () => {
        // The first send fails and waits out its backoff: the row is the user's meanwhile.
        let attempts = 0
        stubFetch({
            ...listRoutes([ticket({ number: 7 })]),
            'PUT /api/v1/tickets/t-1': () => (++attempts === 1 ? problem(503, 'unavailable') : ok(ticket({ title: 'Mine', version: 2, number: 7 }))),
        })
        const { engine, db, clock } = await startEngine()
        await engine.updateTicket('t-1', { title: 'Mine' })
        await engine.idle()
        // As an older version of the app stored it: no number on either copy.
        await db.write(async (tx) => {
            const { number: _a, ...row } = (await tx.tickets.get('t-1'))!
            const { number: _b, ...server } = (await tx.serverTickets.get('t-1'))!
            await tx.tickets.put(row as never)
            await tx.serverTickets.put(server as never)
        })
        expect((await db.snapshot()).tickets[0].number).toBeUndefined()

        expect(await engine.hydrate()).toBe(true)
        const hydrated = await db.snapshot()
        expect(hydrated.tickets).toMatchObject([{ id: 't-1', title: 'Mine', number: 7 }])
        expect(hydrated.outbox).toMatchObject([{ kind: 'update', entity_id: 't-1' }])

        clock.advance(60_000)
        await engine.idle()
        expect((await db.snapshot()).tickets).toMatchObject([{ id: 't-1', title: 'Mine', version: 2, number: 7 }])
    })

    it('takes the number from a change-feed frame onto a row with an unsent edit, and leaves the edit', async () => {
        stubFetch({ ...listRoutes([ticket()]), 'PUT /api/v1/tickets/t-1': () => problem(503, 'unavailable') })
        const { engine, db } = await startEngine()
        await engine.updateTicket('t-1', { title: 'Mine' })
        await engine.idle()

        await engine.applyRemote({
            type: 'ticket.updated',
            ticket_id: 't-1',
            version: 2,
            ticket: ticket({ version: 2, description: 'Theirs', number: 4 }),
        })
        expect((await db.snapshot()).tickets).toMatchObject([{ title: 'Mine', description: '', number: 4 }])
    })

    it('follows a project.updated that changes the key, and keeps the key on one that leaves it out', async () => {
        stubFetch(listRoutes([ticket({ number: 7 })]))
        const { engine, db } = await startEngine()

        await engine.applyRemote({
            type: 'project.updated',
            project_id: 'p-1',
            team_id: 'team-1',
            actor_id: 'acc-other',
            at: '2026-01-01T00:00:00Z',
            project: { ...PROJECT, key: 'MOB' },
        })
        let snapshot = await db.snapshot()
        expect(snapshot.projects[0]).toMatchObject({ name: 'Launch', key: 'MOB' })
        expect(identifierOf(snapshot.tickets[0], snapshot.projects)).toBe('MOB-7')

        const { key: _key, ...withoutKey } = PROJECT
        await engine.applyRemote({
            type: 'project.updated',
            project_id: 'p-1',
            team_id: 'team-1',
            actor_id: 'acc-other',
            at: '2026-01-01T00:00:00Z',
            project: { ...withoutKey, name: 'Renamed' },
        })
        snapshot = await db.snapshot()
        expect(snapshot.projects[0]).toMatchObject({ name: 'Renamed', key: 'MOB' })
    })

    it('takes the key of a project created elsewhere from its frame', async () => {
        stubFetch({ ...listRoutes(), 'POST /api/v1/projects/list': () => page([PROJECT]) })
        const { engine, db } = await startEngine()
        await engine.applyRemote({
            type: 'project.updated',
            project_id: 'p-2',
            team_id: 'team-1',
            actor_id: 'acc-other',
            at: '2026-01-01T00:00:00Z',
            project: { id: 'p-2', team_id: 'team-1', name: 'Growth', key: 'GRO', board_id: null, columns: [] },
        })
        expect((await db.snapshot()).projects.find((p) => p.id === 'p-2')).toMatchObject({ key: 'GRO' })
    })
})
