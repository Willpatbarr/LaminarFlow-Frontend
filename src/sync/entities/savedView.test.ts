import { afterEach, describe, expect, it, vi } from 'vitest'

import { bodyOf, ok, problem, stubFetch } from '@/testing/fetch'

import { listRoutes, page, startEngine } from '../testing/harness'
import { isTempId } from '../types'
import { sameConfig } from './savedView'

// Saved views (LAM-118): an unversioned entity whose edits and deletes the server allows
// to the owner alone.

afterEach(() => {
    vi.unstubAllGlobals()
})

const stamp = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
const FILTER = { op: 'and', conditions: [{ field: 'status', op: 'in', value: ['s-todo'] }] }
const BUGS = {
    id: 'sv-1',
    team_id: 'team-1',
    project_id: 'p-1',
    board_id: null,
    layout: 'list',
    name: 'Bugs',
    is_shared: false,
    owner_account_id: 'acc-me',
    config: { filter: FILTER, group: 'epic' },
    ...stamp,
}

async function started(extra: Parameters<typeof stubFetch>[0] = {}, views: unknown[] = [BUGS]) {
    stubFetch({ ...listRoutes([], [], [], { savedViews: views }), ...extra })
    const run = await startEngine()
    await run.engine.idle()
    return run
}

describe('hydration', () => {
    it('holds the views the server lists, with a constant version', async () => {
        const { db } = await started()

        expect((await db.snapshot()).savedViews).toEqual([
            {
                id: 'sv-1',
                team_id: 'team-1',
                project_id: 'p-1',
                board_id: null,
                layout: 'list',
                name: 'Bugs',
                is_shared: false,
                owner_account_id: 'acc-me',
                config: { filter: FILTER, group: 'epic' },
                updated_at: '2026-01-01T00:00:00Z',
                version: 1,
            },
        ])
    })

    it('drops a view the server no longer lists', async () => {
        const { engine, db } = await started()
        stubFetch(listRoutes([], [], [], { savedViews: [] }))

        await engine.hydrate()

        expect((await db.snapshot()).savedViews).toEqual([])
    })
})

describe('create', () => {
    it('shows the view at once, sends the whole setup, then takes the server id', async () => {
        let sent: unknown
        const { engine, db } = await started({
            'POST /api/v1/saved-views': async (request) => {
                sent = await bodyOf(request)
                return ok({ ...BUGS, id: 'sv-new', name: 'Board', layout: 'board', board_id: 'b-1', is_shared: true })
            },
        })

        const row = await engine.create('saved_view', {
            team_id: 'team-1',
            project_id: 'p-1',
            board_id: 'b-1',
            layout: 'board',
            name: 'Board',
            is_shared: true,
            config: { filter: FILTER },
        })
        expect(isTempId(row.id)).toBe(true)
        expect(row.owner_account_id).toBe('acc-me')
        expect((await db.snapshot()).savedViews.map((view) => view.name).toSorted()).toEqual(['Board', 'Bugs'])
        await engine.idle()

        expect(sent).toEqual({
            team_id: 'team-1',
            project_id: 'p-1',
            board_id: 'b-1',
            layout: 'board',
            name: 'Board',
            is_shared: true,
            config: { filter: FILTER },
        })
        const snapshot = await db.snapshot()
        expect(snapshot.savedViews.map((view) => view.id).toSorted()).toEqual(['sv-1', 'sv-new'])
        expect(snapshot.outbox).toEqual([])
    })

    it('leaves out the board and project of a team-wide list view', async () => {
        let sent: Record<string, unknown> = {}
        const { engine } = await started({
            'POST /api/v1/saved-views': async (request) => {
                sent = await bodyOf(request)
                return ok({ ...BUGS, id: 'sv-new', project_id: null })
            },
        })

        await engine.create('saved_view', {
            team_id: 'team-1',
            project_id: null,
            board_id: null,
            layout: 'list',
            name: 'All',
            is_shared: false,
            config: {},
        })
        await engine.idle()

        expect(sent).toEqual({ team_id: 'team-1', layout: 'list', name: 'All', is_shared: false, config: {} })
    })

    it('parks a create the server refuses, with its code', async () => {
        const { engine, db } = await started({
            'POST /api/v1/saved-views': () => problem(422, 'filter_invalid', [{ location: 'body.config.filter', message: 'bad' }]),
        })
        await engine.create('saved_view', {
            team_id: 'team-1',
            project_id: null,
            board_id: null,
            layout: 'list',
            name: 'Bad',
            is_shared: false,
            config: {},
        })
        await engine.idle()

        const [entry] = (await db.snapshot()).outbox
        expect(entry).toMatchObject({ state: 'failed', error: { code: 'filter_invalid' } })
    })
})

describe('update and delete', () => {
    it('re-saves name, sharing and config in one PUT with no If-Match', async () => {
        let body: unknown
        let ifMatch: string | null = 'unset'
        const { engine, db } = await started({
            'PUT /api/v1/saved-views/sv-1': async (request) => {
                body = await bodyOf(request)
                ifMatch = request.headers.get('If-Match')
                return ok({ ...BUGS, name: 'Defects', is_shared: true, config: { group: 'status' } })
            },
        })

        expect(await engine.update('saved_view', 'sv-1', { name: 'Defects', is_shared: true, config: { group: 'status' } })).toBe(true)
        expect((await db.snapshot()).savedViews[0]).toMatchObject({ name: 'Defects', is_shared: true })
        await engine.idle()

        expect(body).toEqual({ name: 'Defects', is_shared: true, config: { group: 'status' } })
        expect(ifMatch).toBeNull()
    })

    it('parks an edit of someone else\'s shared view (403 saved_view_not_owner)', async () => {
        const { engine, db } = await started({
            'PUT /api/v1/saved-views/sv-1': () => problem(403, 'saved_view_not_owner'),
        })
        await engine.update('saved_view', 'sv-1', { name: 'Mine now' })
        await engine.idle()

        const [entry] = (await db.snapshot()).outbox
        expect(entry).toMatchObject({ state: 'failed', error: { code: 'saved_view_not_owner' } })
    })

    it('deletes with a DELETE and forgets the row', async () => {
        let deleted = false
        const { engine, db } = await started({
            'DELETE /api/v1/saved-views/sv-1': () => {
                deleted = true
                return new Response(null, { status: 204 })
            },
        })

        expect(await engine.archive('saved_view', 'sv-1')).toBe(true)
        expect((await db.snapshot()).savedViews).toEqual([])
        await engine.idle()

        expect(deleted).toBe(true)
        expect((await db.snapshot()).outbox).toEqual([])
    })
})

// LFW-128: saved_view.created / updated / deleted (LFS-77, docs/realtime.md). Shared views reach
// the team, private ones their owner. The 15 s poll stays, for servers that send none.
describe('the change feed', () => {
    const TEAM_VIEW = { ...BUGS, id: 'sv-2', name: 'Team bugs', is_shared: true, owner_account_id: 'acc-other' }
    const frame = (type: string, view: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
        type: `saved_view.${type}`,
        saved_view_id: view.id,
        team_id: view.team_id,
        actor_id: 'acc-other',
        at: '2026-01-02T00:00:00Z',
        saved_view: view,
        ...extra,
    })
    const views = async (db: Awaited<ReturnType<typeof started>>['db']) =>
        (await db.snapshot()).savedViews.toSorted((a, b) => a.id.localeCompare(b.id))

    it('adds a teammate\'s new view', async () => {
        const { engine, db } = await started()
        expect(await engine.applyRemote(frame('created', TEAM_VIEW))).toBe(true)
        expect((await views(db)).map((view) => [view.id, view.name])).toEqual([
            ['sv-1', 'Bugs'],
            ['sv-2', 'Team bugs'],
        ])
        expect((await db.snapshot()).outbox).toEqual([])
    })

    it('renames a view, and adds one it did not hold (made shared)', async () => {
        const { engine, db } = await started({}, [BUGS, TEAM_VIEW])
        await engine.applyRemote(frame('updated', { ...TEAM_VIEW, name: 'Renamed', updated_at: '2026-01-02T00:00:00Z' }))
        await engine.applyRemote(frame('updated', { ...TEAM_VIEW, id: 'sv-3', name: 'Now shared' }))
        expect((await views(db)).map((view) => [view.id, view.name, view.updated_at])).toEqual([
            ['sv-1', 'Bugs', '2026-01-01T00:00:00Z'],
            ['sv-2', 'Renamed', '2026-01-02T00:00:00Z'],
            ['sv-3', 'Now shared', '2026-01-01T00:00:00Z'],
        ])
    })

    it('removes a deleted view, and a later frame does not bring it back', async () => {
        const { engine, db } = await started({}, [BUGS, TEAM_VIEW])
        expect(await engine.applyRemote(frame('deleted', TEAM_VIEW))).toBe(true)
        expect((await views(db)).map((view) => view.id)).toEqual(['sv-1'])

        await engine.applyRemote(frame('updated', { ...TEAM_VIEW, name: 'Late' }))
        expect((await views(db)).map((view) => view.id)).toEqual(['sv-1'])
    })

    it('keeps the owner\'s view made private: deleted to the team, then updated to the owner', async () => {
        const mine = { ...TEAM_VIEW, owner_account_id: 'acc-me' }
        const { engine, db } = await started({}, [BUGS, mine])
        await engine.applyRemote(frame('deleted', mine, { actor_id: 'acc-me' }))
        await engine.applyRemote(frame('updated', { ...mine, is_shared: false }, { actor_id: 'acc-me' }))

        expect((await views(db)).map((view) => [view.id, view.is_shared])).toEqual([
            ['sv-1', false],
            ['sv-2', false],
        ])
    })

    it('does not bring back the owner\'s private view it deleted, whatever comes late', async () => {
        const { engine, db } = await started({}, [BUGS, TEAM_VIEW])
        // BUGS is acc-me's own private view: deleted on another device, then a late update.
        await engine.applyRemote(frame('deleted', BUGS, { actor_id: 'acc-me' }))
        await engine.applyRemote(frame('updated', { ...BUGS, name: 'Late' }, { actor_id: 'acc-me' }))
        expect((await views(db)).map((view) => view.id)).toEqual(['sv-2'])
    })

    it('does not bring back a view deleted here when a late update of it arrives', async () => {
        const { engine, db } = await started({ 'DELETE /api/v1/saved-views/sv-1': () => new Response(null, { status: 204 }) }, [
            BUGS,
            TEAM_VIEW,
        ])
        await engine.archive('saved_view', 'sv-1')
        await engine.idle()
        await engine.applyRemote(frame('updated', { ...BUGS, name: 'Late' }, { actor_id: 'acc-me' }))
        expect((await views(db)).map((view) => view.id)).toEqual(['sv-2'])
    })

    it('does not bring back someone else\'s private view, which never reaches this account', async () => {
        const { engine, db } = await started({}, [BUGS, TEAM_VIEW])
        await engine.applyRemote(frame('deleted', TEAM_VIEW))
        await engine.applyRemote(frame('updated', { ...TEAM_VIEW, is_shared: false }))
        expect((await views(db)).map((view) => view.id)).toEqual(['sv-1'])
    })

    it('holds a view of another team without touching this team\'s', async () => {
        const { engine, db } = await started()
        await engine.applyRemote(frame('created', { ...TEAM_VIEW, id: 'sv-9', team_id: 'team-2', project_id: null }))
        expect((await views(db)).map((view) => [view.id, view.team_id])).toEqual([
            ['sv-1', 'team-1'],
            ['sv-9', 'team-2'],
        ])
        await engine.applyRemote(frame('deleted', { ...TEAM_VIEW, id: 'sv-9', team_id: 'team-2', project_id: null }))
        expect((await views(db)).map((view) => view.id)).toEqual(['sv-1'])
    })

    it('ignores a frame it cannot read', async () => {
        const { engine, db } = await started({}, [BUGS, TEAM_VIEW])
        const bad = [
            { type: 'saved_view.created', saved_view_id: 'sv-x' },
            frame('created', { ...TEAM_VIEW, id: 'sv-x' }, { saved_view_id: 'sv-y' }),
            frame('created', { ...TEAM_VIEW, id: 'sv-x', name: 7 }),
            frame('created', { ...TEAM_VIEW, id: 'sv-x', is_shared: 'yes' }),
            frame('created', { ...TEAM_VIEW, id: 'sv-x', layout: 'grid' }),
            frame('created', { ...TEAM_VIEW, id: 'sv-x', config: null }),
            frame('archived', TEAM_VIEW),
            frame('deleted', { ...TEAM_VIEW, team_id: undefined }),
        ]
        for (const one of bad) expect(await engine.applyRemote(one)).toBe(false)
        expect((await views(db)).map((view) => [view.id, view.name])).toEqual([
            ['sv-1', 'Bugs'],
            ['sv-2', 'Team bugs'],
        ])
    })

    it('a list on the wire when frames arrive does not undo them', async () => {
        let listed: unknown[] = [BUGS, TEAM_VIEW]
        const waiting: (() => void)[] = []
        let hold = false
        const { engine, db } = await started({
            'POST /api/v1/saved-views/list': () => {
                const answer = page(listed)
                if (!hold) return answer
                return new Promise<Response>((resolve) => waiting.push(() => resolve(answer)))
            },
        })
        await engine.idle()
        hold = true
        listed = [BUGS, TEAM_VIEW, { ...TEAM_VIEW, id: 'sv-3', name: 'Doomed' }]
        engine.refreshSavedViews()
        await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0))

        // Renamed, and a view made and deleted, after the list was asked for: the frames wait
        // for the list and land on top of it.
        const applied = Promise.all([
            engine.applyRemote(frame('updated', { ...TEAM_VIEW, name: 'Renamed' })),
            engine.applyRemote(frame('created', { ...TEAM_VIEW, id: 'sv-3', name: 'Doomed' })),
            engine.applyRemote(frame('deleted', { ...TEAM_VIEW, id: 'sv-3', name: 'Doomed' })),
        ])
        waiting.splice(0).forEach((go) => go())
        await applied
        await engine.idle()

        expect((await views(db)).map((view) => [view.id, view.name])).toEqual([
            ['sv-1', 'Bugs'],
            ['sv-2', 'Renamed'],
        ])
    })
})

describe('sameConfig', () => {
    it('does not mind the order of keys, which jsonb does not keep', () => {
        expect(
            sameConfig(
                { filter: { op: 'and', conditions: [{ field: 'status', op: 'in', value: ['a'] }] }, group: 'epic' },
                { group: 'epic', filter: { conditions: [{ value: ['a'], op: 'in', field: 'status' }], op: 'and' } },
            ),
        ).toBe(true)
        expect(sameConfig({ group: 'epic' }, { group: 'status' })).toBe(false)
    })
})
