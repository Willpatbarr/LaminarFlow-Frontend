import { api } from '@/api/client'
import { classify } from '@/api/errors'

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
