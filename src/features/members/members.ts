import { createSignal, untrack } from 'solid-js'

import { api } from '@/api/client'
import type { components } from '@/api/schema'
import { PAGE_SIZE } from '@/sync/http'

/*
┌─ members ───────────────────────────────────────
│  the people who share a team with the signed-in account (LAM-121, ADR 0009)
├─ out ───────────────────────────────────────────
│      Member            the server's body: account_id, display_name, email, role
│      members()         the list last loaded, by name; empty until it is
│      loadMembers()     asks for it (one request at a time); true when it answered
│      ensureMembers()   loadMembers() once: a no-op after it has answered (LAM-128)
│      memberName(id)    a person's display name, or undefined when not known
│      teamMembers(id)   the people in one team, by name; empty until asked for
│      ensureTeamMembers(id)   asks the server for one team's people, once
│      loadTeamMembers(id)     asks again, for a dialog that has just opened
│      refreshMembers()  forgets both and asks again for what was being shown (a team joined)
*/
// Who can be assigned a ticket or asked for a review is a member of the team the
// ticket or document belongs to (ADR 0009), so the pickers read `teamMembers`. The
// whole list is for names: a person no longer visible is not in it, and the screens
// fall back to their neutral wording ("Someone else").
// Not a sync entity: nothing in the change feed announces a joiner, so the list
// is asked for when a screen needs names (a comment thread, the reviewer picker)
// and kept for the page's life. A failed ask leaves the old list, and the screens
// fall back to the neutral wording they had before there was a list.

export type Member = components['schemas']['MemberBody']

const [list, setList] = createSignal<Member[]>([])
let inFlight: Promise<boolean> | null = null
let answered = false
// A change of account or of teams during a request makes its answer stale.
let generation = 0

const [byTeam, setByTeam] = createSignal<Record<string, Member[]>>({})
const teamRequests = new Map<string, Promise<boolean>>()

async function listPages(filter?: unknown): Promise<Member[] | null> {
    const found: Member[] = []
    let cursor: string | undefined
    for (;;) {
        const body = { limit: PAGE_SIZE, cursor, ...(filter ? { filter } : {}) } as { limit: number; cursor?: string }
        const { data } = await api.POST('/api/v1/members/list', { body })
        if (!data) return null
        found.push(...(data.items ?? []))
        if (!data.has_more || !data.next_cursor) break
        cursor = data.next_cursor
    }
    return found
}

export const members = list

export function loadMembers(): Promise<boolean> {
    if (inFlight) return inFlight
    const asked = generation
    let request: Promise<boolean> | null = null
    request = (async () => {
        try {
            const found = await listPages()
            if (!found || asked !== generation) return false
            setList(found)
            answered = true
            return true
        } catch {
            return false
        } finally {
            if (inFlight === request) inFlight = null
        }
    })()
    inFlight = request
    return request
}

/** For screens that only need names to be there (assignee markers, pickers):
 *  asks once, and again only after a failed ask or a `clearMembers`. */
export function ensureMembers(): Promise<boolean> {
    return answered ? Promise.resolve(true) : loadMembers()
}

export function memberName(id: string | null): string | undefined {
    if (id === null) return undefined
    return list().find((member) => member.account_id === id)?.display_name
}

/** The people in one team, by name, once `ensureTeamMembers(teamId)` has answered. */
export function teamMembers(teamId: string): Member[] {
    return (byTeam()[teamId] ?? []).toSorted((a, b) => a.display_name.localeCompare(b.display_name))
}

/** Whether `teamMembers(teamId)` holds the server's answer. */
export function teamMembersKnown(teamId: string): boolean {
    return teamId in byTeam()
}

/** Asks for one team's people (the `team` filter), once per team; again after a failure or a
 *  `refreshMembers`. True when the list is there. */
export function ensureTeamMembers(teamId: string): Promise<boolean> {
    if (teamId in untrack(byTeam)) return Promise.resolve(true)
    return loadTeamMembers(teamId)
}

/** Asks for one team's people now, even if they are held (a dialog that opens wants the
 *  latest: nobody is told when someone joins a team). */
export function loadTeamMembers(teamId: string): Promise<boolean> {
    const pending = teamRequests.get(teamId)
    if (pending) return pending
    const asked = generation
    let request: Promise<boolean> | null = null
    request = (async () => {
        try {
            const found = await listPages({ op: 'and', conditions: [{ field: 'team', op: 'eq', value: teamId }] })
            if (!found || asked !== generation) return false
            setByTeam((all) => ({ ...all, [teamId]: found }))
            return true
        } catch {
            return false
        } finally {
            if (teamRequests.get(teamId) === request) teamRequests.delete(teamId)
        }
    })()
    teamRequests.set(teamId, request)
    return request
}

/** The account's teams changed (it joined one): who its teammates are changed with them. The
 *  lists already held are asked for again and replaced when they answer; nothing is emptied
 *  first, so no picker flickers. */
export function refreshMembers(): void {
    const teams = Object.keys(untrack(byTeam))
    const hadList = answered
    generation += 1
    inFlight = null
    teamRequests.clear()
    if (hadList) void loadMembers()
    for (const team of teams) void loadTeamMembers(team)
}

/** Forgets the list, for when the account changes. */
export function clearMembers() {
    generation += 1
    setList([])
    answered = false
    inFlight = null
    teamRequests.clear()
    setByTeam({})
}
