import { api } from '@/api/client'
import { classify } from '@/api/errors'
import type { components } from '@/api/schema'

/*
┌─ teams ─────────────────────────────────────────
│  a team's invite code: read it, replace it (ADR 0009). Owners and admins only.
├─ out ───────────────────────────────────────────
│      readInviteCode(teamId)      GET  /teams/{id}/invite-code
│      replaceInviteCode(teamId)   POST /teams/{id}/invite-code/replace
│      CodeResult                  { ok, code } or why not
*/
// The code is a credential: it is asked for when the section is on screen and held
// only by that section. Nothing here stores it, logs it or puts it in a URL.

export type CodeResult =
    | { ok: true; code: string }
    | {
          ok: false
          /** not_admin: a member who is neither owner nor admin (403 not_team_admin); gone: the
           *  team is not one of yours (404); offline: no answer; server: anything else. */
          reason: 'not_admin' | 'gone' | 'offline' | 'server'
      }

function failure(response: Response, code: string | undefined): CodeResult {
    const kind = classify(response)
    if (code === 'not_team_admin' || kind === 'forbidden') return { ok: false, reason: 'not_admin' }
    if (kind === 'not_found') return { ok: false, reason: 'gone' }
    if (kind === 'network') return { ok: false, reason: 'offline' }
    return { ok: false, reason: 'server' }
}

export async function readInviteCode(teamId: string): Promise<CodeResult> {
    try {
        const { data, error, response } = await api.GET('/api/v1/teams/{id}/invite-code', { params: { path: { id: teamId } } })
        if (data) return { ok: true, code: data.code }
        return failure(response, (error as { code?: string } | undefined)?.code)
    } catch {
        return { ok: false, reason: 'offline' }
    }
}

export async function replaceInviteCode(teamId: string): Promise<CodeResult> {
    try {
        const { data, error, response } = await api.POST('/api/v1/teams/{id}/invite-code/replace', {
            params: { path: { id: teamId } },
        })
        if (data) return { ok: true, code: data.code }
        return failure(response, (error as { code?: string } | undefined)?.code)
    } catch {
        return { ok: false, reason: 'offline' }
    }
}

/*
┌─ teams ─────────────────────────────────────────
│  the columns every board of a team shares (ADR 0012)
├─ out ───────────────────────────────────────────
│      readTeamColumns(teamId)                    GET /teams/{id}/board-columns
│      saveTeamColumns(teamId, version, columns)  PUT /teams/{id}/board-columns
│      ColumnsResult                              { ok, columns } or why not
*/

export type TeamColumns = Omit<components['schemas']['TeamColumnsOutputBody'], '$schema'>

export type ColumnsResult =
    | { ok: true; columns: TeamColumns }
    /** stale: saved by someone else since they were read; refused: the server says why. */
    | { ok: false; reason: 'stale' | 'refused' | 'offline' | 'server'; message?: string }

type Failure = { errors?: { message?: string }[] | null } | undefined

function columnsFailure(response: Response, error: unknown): ColumnsResult {
    const kind = classify(response)
    if (kind === 'conflict') return { ok: false, reason: 'stale' }
    if (kind === 'network') return { ok: false, reason: 'offline' }
    if (kind === 'validation') {
        const message = (error as Failure)?.errors?.[0]?.message
        return { ok: false, reason: 'refused', message: message && `Not saved: ${message}.` }
    }
    return { ok: false, reason: 'server' }
}

export async function readTeamColumns(teamId: string): Promise<ColumnsResult> {
    try {
        const { data, error, response } = await api.GET('/api/v1/teams/{id}/board-columns', { params: { path: { id: teamId } } })
        return data ? { ok: true, columns: data } : columnsFailure(response, error)
    } catch {
        return { ok: false, reason: 'offline' }
    }
}

export async function saveTeamColumns(teamId: string, version: number, columns: TeamColumns['columns']): Promise<ColumnsResult> {
    try {
        const { data, error, response } = await api.PUT('/api/v1/teams/{id}/board-columns', {
            params: { path: { id: teamId } },
            body: { version, columns },
        })
        return data ? { ok: true, columns: data } : columnsFailure(response, error)
    } catch {
        return { ok: false, reason: 'offline' }
    }
}
