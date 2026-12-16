import { useLocation, useNavigate } from '@solidjs/router'
import { createEffect } from 'solid-js'

import { boardById, rememberedPick, rememberPick, sync, type Project, type Team } from '@/sync'

import {
    addressWithPick,
    ALL_TEAMS,
    formPrefill,
    NO_PICK,
    pickOfAddress,
    prefilledSearch,
    samePick,
    scopeProjects,
    settlePick,
    type Pick,
} from './rules'

/*
┌─ context ───────────────────────────────────────
│  pick: the remembered team-and-project pick, live (LFW-3). The rules are in rules.ts.
├─ out ───────────────────────────────────────────
│      currentPick, setPick, pickedTeam, pickedProject, isAllTeams, scopeOf, prefill
│      useAddressPick   the app shell's one effect: the address and the pick follow each other
├─ example ───────────────────────────────────────
│      const scope = () => scopeOf(location.pathname, location.search)   what a list page shows
*/

/** Whether there is anything to judge a pick against yet: data on disk, or the server's answer. */
function ready(): boolean {
    return sync.loaded && (sync.hydrated || sync.projects.length > 0 || sync.teams.length > 0)
}

/** The pick as it can be shown now (rule 3). Before anything has loaded, the stored one. */
export function currentPick(): Pick {
    const stored = rememberedPick()
    return ready() ? settlePick(stored, sync.teams, sync.projects) : stored
}

export function setPick(pick: Pick): void {
    rememberPick(ready() ? settlePick(pick, sync.teams, sync.projects) : pick)
}

export function isAllTeams(pick: Pick = currentPick()): boolean {
    return pick.team === ALL_TEAMS
}

/** The picked team; undefined for All teams or before there is one. */
export function pickedTeam(pick: Pick = currentPick()): Team | undefined {
    return sync.teams.find((team) => team.id === pick.team)
}

export function pickedProject(pick: Pick = currentPick()): Project | undefined {
    return pick.project ? sync.projects.find((project) => project.id === pick.project) : undefined
}

const boardProject = (id: string) => boardById(id)?.project_id

/** What a page at this address shows: what the address states (settled), else the pick.
 *  Pages read this rather than the pick, so the screen is always what the address says. */
export function scopeOf(pathname: string, search: string): Pick {
    const stated = pickOfAddress(pathname, search, sync.projects, boardProject)
    if (!stated) return currentPick()
    return ready() ? settlePick(stated, sync.teams, sync.projects) : stated
}

export function scopeProjectsOf(pick: Pick): Project[] {
    return scopeProjects(pick, sync.projects).toSorted((a, b) => a.name.localeCompare(b.name))
}

/** What a "new …" form starts on (rule 8). */
export function prefill(pick: Pick = currentPick()): { team: string | null; project: string | null } {
    return formPrefill(pick, sync.projects)
}

/** The app shell's one effect (rules 4 and 5). A list page that names no team or project
 *  is filled in from the pick (replacing the entry, so Back is not one step longer); an
 *  address that names them becomes the pick; and once the server has answered, a pick or
 *  an address naming something gone is put right. */
export function useAddressPick(): void {
    const location = useLocation()
    const navigate = useNavigate()
    createEffect(
        // Decided here, where every read is tracked; the callback only acts.
        (): string | null => {
            // Nothing to judge against: no team at all is the no-team screen's business.
            if (!ready() || sync.teams.length === 0) return null
            const path = location.pathname
            const search = location.search
            const hash = location.hash
            const pick = currentPick()
            const stored = rememberedPick()
            const filled = prefilledSearch(path, search, pick)
            if (filled !== null) return JSON.stringify({ go: `${path}${filled}${hash}` })
            const stated = pickOfAddress(path, search, sync.projects, boardProject)
            if (stated) {
                const settled = settlePick(stated, sync.teams, sync.projects)
                // An address naming a team or project that is gone says what the screen no
                // longer shows: once the server has answered, it is put right. A team,
                // project or board page says "not found" itself.
                const named = /^\/(teams|projects|boards)\//.test(path)
                const rewritten = sync.hydrated && !named && !samePick(settled, stated) ? addressWithPick(search, settled) : null
                return JSON.stringify({
                    keep: samePick(settled, stored) ? null : settled,
                    go: rewritten !== null && rewritten !== search ? `${path}${rewritten}${hash}` : null,
                })
            }
            // The stored pick names something gone: keep the corrected one.
            if (sync.hydrated && !samePick(pick, stored) && !samePick(pick, NO_PICK)) return JSON.stringify({ keep: pick })
            return null
        },
        (plan) => {
            if (!plan) return
            const { keep, go } = JSON.parse(plan) as { keep?: Pick | null; go?: string | null }
            if (keep) rememberPick(keep)
            if (go) navigate(go, { replace: true })
        },
    )
}
