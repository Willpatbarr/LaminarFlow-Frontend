import type { components } from '@/api/schema'

import { answer, listAll, listEach, PAGE_SIZE, type Codec, type Outcome, type RemoteEvent } from '../http'
import type { SavedView, SavedViewFields } from '../types'
import type { Entity } from './entity'

/*
┌─ sync/entities ─────────────────────────────────
│  saved views: the ninth entity (LAM-118)
├─ out ───────────────────────────────────────────
│      savedViewEntity   the registry entry
│      toSavedView, savedViewFieldsOf, sameConfig
*/
// A saved view is a team's (or a person's) stored list or board setup. How it
// differs from a ticket, and nothing else:
//  - the server keeps NO version: no If-Match, no 409. Rows hold a constant 1
//    and `unversioned` makes the change feed an upsert / remove on the id.
//  - the server announces NOTHING on the change feed (LAM-86: "no realtime
//    events"), so `parseEvent` reads no frame. What a teammate, or you on another
//    device, made, changed or deleted is found by listing: with every hydration,
//    and on its own every few seconds (`refreshSavedViews`, LFW-71).
//  - the list returns the caller's own private views plus the team's shared
//    ones, per team; this entity lists every team the account has.
//  - editing and deleting are owner-only: a 403 `saved_view_not_owner` parks the
//    entry as failed. The screens only offer them where `canEdit` says so.
//  - the create sends its stored `Idempotency-Key` (LAM-127). A name is not
//    unique, so the key is what stops a create whose answer was lost from making
//    a second view.

type SavedViewBody = components['schemas']['SavedViewBody']

export const toSavedView = (body: SavedViewBody): SavedView => ({
    id: body.id,
    team_id: body.team_id,
    project_id: body.project_id,
    board_id: body.board_id,
    layout: body.layout,
    name: body.name,
    is_shared: body.is_shared,
    owner_account_id: body.owner_account_id,
    config: body.config,
    updated_at: body.updated_at,
    version: 1,
})

export const savedViewFieldsOf = (view: SavedViewFields): SavedViewFields => ({
    name: view.name,
    is_shared: view.is_shared,
    config: view.config,
})

/** Key order is not a difference: the server stores `config` as jsonb, which
 *  does not keep it. */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
    if (typeof value === 'object' && value !== null) {
        const record = value as Record<string, unknown>
        return `{${Object.keys(record)
            .filter((key) => record[key] !== undefined)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
            .join(',')}}`
    }
    return JSON.stringify(value) ?? 'null'
}

export const sameConfig = (a: SavedViewFields['config'], b: SavedViewFields['config']) => canonical(a) === canonical(b)

const codec: Codec<SavedView, never> = { row: toSavedView, conflict: () => null }

// Nothing to read: see the header.
const parseSavedViewEvent = (): RemoteEvent<'saved_view', SavedView> | null => null

export const savedViewEntity: Entity<'saved_view'> = {
    name: 'saved_view',

    rules: {
        unversioned: true,
        tempPrefix: 'tmp_saved_view_',
        fieldsOf: savedViewFieldsOf,
        sameFields: (a, b) => a.name === b.name && a.is_shared === b.is_shared && sameConfig(a.config, b.config),
        fromCreate: (id, payload, stamp) => ({
            id,
            ...payload,
            owner_account_id: stamp.accountId,
            updated_at: stamp.at,
            version: 1,
        }),
        edit: (base, fields, stamp) => ({ ...base, ...savedViewFieldsOf(fields), updated_at: stamp.at }),
        // A saved view cannot be unarchived; the engine never asks.
        restore: (archived) => archived,
        copyOf: (row) => ({
            ...savedViewFieldsOf(row),
            team_id: row.team_id,
            project_id: row.project_id,
            board_id: row.board_id,
            layout: row.layout,
        }),
        conflictIsArchive: () => false,
        conflictIsBy: () => true,
    },

    remote: {
        async list(api) {
            const teams = await listAll((cursor) =>
                api.POST('/api/v1/teams/list', { body: { limit: PAGE_SIZE, cursor } }),
            )
            // Several teams at once (LFW-124), in team order.
            return listEach(teams, async (team) => {
                const listed = await listAll((cursor) =>
                    api.POST('/api/v1/saved-views/list', { body: { team_id: team.id, limit: PAGE_SIZE, cursor } }),
                )
                return listed.map(toSavedView)
            })
        },

        async send(api, entry): Promise<Outcome<SavedView, never>> {
            if (entry.kind === 'unarchive') {
                return { type: 'http', error: { status: 400, code: 'unsupported', errors: [] } }
            }
            if (entry.kind === 'create') {
                const { team_id, project_id, board_id, layout, name, is_shared, config } = entry.payload
                return answer(
                    entry,
                    () =>
                        api.POST('/api/v1/saved-views', {
                            params: { header: { 'Idempotency-Key': entry.idempotency_key } },
                            body: {
                                team_id,
                                layout,
                                name,
                                is_shared,
                                config,
                                ...(project_id ? { project_id } : {}),
                                ...(board_id ? { board_id } : {}),
                            },
                        }),
                    codec,
                )
            }
            const path = { id: entry.entity_id }
            if (entry.kind === 'archive') {
                return answer(entry, () => api.DELETE('/api/v1/saved-views/{id}', { params: { path } }), codec)
            }
            const { name, is_shared, config } = entry.payload
            return answer(
                entry,
                () => api.PUT('/api/v1/saved-views/{id}', { params: { path }, body: { name, is_shared, config } }),
                codec,
            )
        },

        parseEvent: parseSavedViewEvent,
    },
}
