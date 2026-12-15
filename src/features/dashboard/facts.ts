import type { Hue } from '@/components/ui/StatusPill'
import type { IconName } from '@/components/ui/icons/Icon'
import { formatDay, progressOf, type Progress } from '@/features/hierarchy/kinds'
import { hueFor, isStarted } from '@/features/tickets/statusLook'
import {
    documentById,
    epicById,
    epicsForProject,
    folderById,
    foldersForProject,
    identifierOf,
    milestoneById,
    milestonesForProject,
    resolveId,
    savedViewById,
    sprintById,
    sprintsForProject,
    statusesForProject,
    sync,
    ticketById,
    type Milestone,
    type Status,
    type Ticket,
} from '@/sync'

import { HUES, type Box, type Piece, type Pin } from './layout'

/*
┌─ dashboard ─────────────────────────────────────
│  what the pieces say, read from the store's rows every time
├─ out ───────────────────────────────────────────
│      tallies(statuses, tickets)        a project's statuses in board order, counted; "No status" first when used
│      ticketsIn(tickets, statusId)      a status's tickets in board order
│      currentMilestone(…)               the milestone being worked on
│      firstStatus(statuses, tickets)    where a new count or list starts
│      nextHue(used)                     the least used colour, so neighbours differ
│      linkUrl(text)                     a web address or a sibling app's, else null
│      faceOf(pin), pinnable(projectId)  how a pin looks; what a project has to pin
│      tallyOf, milestoneFor, progressFor, pinRoute, stillThere   the same, read from the store
├─ example ───────────────────────────────────────
│      tallies([To Do, Done], [a: none, b: Done])  →  No status 1 · To Do 0 · Done 1
*/
// A port of the Swift app's DashboardFacts.swift. Every project on the dashboard is read
// the same way whichever team it is in: the store holds every team's rows, and a
// project's statuses are its own team's.

/** A status as a piece shows it, with its tickets counted. `statusId` null is "No status". */
export type Tally = { statusId: string | null; name: string; hue: Hue; active: boolean; count: number }

export const NO_STATUS = 'No status'

export function tallies(statuses: readonly Status[], tickets: readonly Pick<Ticket, 'status_id'>[]): Tally[] {
    const counts = new Map<string | null, number>()
    for (const ticket of tickets) counts.set(ticket.status_id, (counts.get(ticket.status_id) ?? 0) + 1)
    const out: Tally[] = statuses.map((status) => ({
        statusId: status.id,
        name: status.name,
        hue: hueFor(status.color),
        active: isStarted(status),
        count: counts.get(status.id) ?? 0,
    }))
    const none = counts.get(null)
    // Tickets with no status are on no board, so this is the one place that shows them.
    if (none !== undefined) out.unshift({ statusId: null, name: NO_STATUS, hue: 'slate', active: false, count: none })
    return out
}

/** A status's tickets in board order. */
export function ticketsIn<T extends Pick<Ticket, 'id' | 'status_id' | 'position'>>(tickets: readonly T[], statusId: string | null): T[] {
    return tickets
        .filter((ticket) => ticket.status_id === statusId)
        .toSorted((a, b) => (a.position !== b.position ? a.position - b.position : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

const doneIds = (statuses: readonly Status[]) => new Set(statuses.filter((status) => status.category === 'done').map((status) => status.id))

/** The milestone being worked on. LaminarFlow marks none as current, so: of those with
 *  something left, the one due first; without dates, the one with the most tickets in
 *  progress, then the most done. With nothing left anywhere, one with no tickets yet,
 *  then a finished one. */
export function currentMilestone(
    milestones: readonly Milestone[],
    tickets: readonly Pick<Ticket, 'milestone_id' | 'status_id'>[],
    statuses: readonly Status[],
): Milestone | null {
    const done = doneIds(statuses)
    const doing = new Set(statuses.filter((status) => status.category === 'in_progress').map((status) => status.id))
    const standings = milestones.map((milestone) => {
        const filed = tickets.filter((ticket) => ticket.milestone_id === milestone.id).map((ticket) => ticket.status_id)
        const finished = filed.filter((id) => id !== null && done.has(id)).length
        const day = milestone.target_date ? milestone.target_date.slice(0, 10) : ''
        return {
            milestone,
            group: filed.length === 0 ? 1 : finished < filed.length ? 0 : 2,
            // After every real day.
            date: day === '' ? '~' : day,
            doing: filed.filter((id) => id !== null && doing.has(id)).length,
            done: finished,
        }
    })
    let best: (typeof standings)[number] | null = null
    for (const one of standings) {
        if (!best) {
            best = one
            continue
        }
        const before =
            one.group !== best.group
                ? one.group < best.group
                : one.date !== best.date
                  ? one.date < best.date
                  : one.doing !== best.doing
                    ? one.doing > best.doing
                    : one.done !== best.done
                      ? one.done > best.done
                      : one.milestone.name.localeCompare(best.milestone.name) < 0
        if (before) best = one
    }
    return best?.milestone ?? null
}

/** The status a project's count or list starts on: the first with unfinished tickets. */
export function firstStatus(statuses: readonly Status[], tickets: readonly Pick<Ticket, 'status_id'>[]): string | null {
    const used = new Set(tickets.map((ticket) => ticket.status_id))
    const open = statuses.find((status) => status.category !== 'done' && used.has(status.id))
    if (open) return open.id
    if (used.has(null)) return null
    return statuses[0]?.id ?? null
}

/** The least used colour, so neighbours differ. */
export function nextHue(used: readonly string[]): Hue {
    const order: Hue[] = ['teal', 'blue', 'green', 'violet', 'clay', 'rust', 'amber', 'slate']
    let best = order[0]
    const count = (hue: Hue) => used.filter((one) => one === hue).length
    for (const hue of order.slice(1)) if (count(hue) < count(best)) best = hue
    return best
}

/** A web address, or one of the sibling apps' (`laminarview://`, `laminarmap://`).
 *  "example.com" is taken as https. Null for anything else. Kept as written (with the
 *  https:// it was given), as the Swift app keeps it. */
export function linkUrl(input: string): string | null {
    const text = input.trim()
    if (text === '' || /\s/.test(text)) return null
    const full = text.includes('://') ? text : `https://${text}`
    let url: URL
    try {
        url = new URL(full)
    } catch {
        return null
    }
    switch (url.protocol.toLowerCase()) {
        case 'http:':
        case 'https:':
            return url.hostname.includes('.') || url.hostname === 'localhost' ? full : null
        case 'laminarview:':
        case 'laminarmap:':
            return full
        default:
            return null
    }
}

/** A box's colour as the screen draws it: a name it does not know is slate. */
export function boxHue(box: Pick<Box, 'hue'>): Hue {
    return (HUES as readonly string[]).includes(box.hue) ? (box.hue as Hue) : 'slate'
}

// ── read from the store ─────────────────────────────────────────────────────

export const ticketsOfProject = (projectId: string) => sync.tickets.filter((ticket) => ticket.project_id === projectId)

/** A status as a piece shows it; null when it was deleted. */
export function tallyOf(projectId: string, statusId: string | null | undefined): Tally | null {
    const wanted = statusId ? resolveId(statusId) : null
    const all = tallies(statusesForProject(projectId), ticketsOfProject(projectId))
    const found = all.find((tally) => tally.statusId === wanted)
    if (found) return found
    return wanted === null ? { statusId: null, name: NO_STATUS, hue: 'slate', active: false, count: 0 } : null
}

/** The milestone a piece shows: the one chosen, or the current one when none was. */
export function milestoneFor(projectId: string, milestoneId: string | null | undefined): Milestone | null {
    if (milestoneId) return milestoneById(milestoneId) ?? null
    return currentMilestone(milestonesForProject(projectId), ticketsOfProject(projectId), statusesForProject(projectId))
}

/** How far a milestone is: done of all its tickets. */
export function progressFor(milestone: Milestone): Progress {
    const tickets = ticketsOfProject(milestone.project_id).filter((ticket) => ticket.milestone_id === milestone.id)
    return progressOf(tickets, doneIds(statusesForProject(milestone.project_id)))
}

/** "3 left", "All done", "No tickets yet". */
export function leftWords(progress: Progress): string {
    const left = progress.total - progress.done
    return progress.total === 0 ? 'No tickets yet' : left === 0 ? 'All done' : `${left} left`
}

export function dayWords(milestone: Milestone): string {
    return formatDay(milestone.target_date) || 'No date'
}

// ── pins ────────────────────────────────────────────────────────────────────

/** A pin as its tile and the picker show it. */
export type PinFace = {
    title: string
    /** "Document", or a ticket's id. */
    tag: string
    icon: IconName
}

const named = (text: string | null | undefined, untitled: string) => (text?.trim() ? text.trim() : untitled)

/** How a pin looks now; null when what it points at is gone (deleted, archived, or no
 *  longer visible to this account). */
export function faceOf(pin: Pin): PinFace | null {
    const id = pin.id ?? ''
    switch (pin.type) {
        case 'ticket': {
            const ticket = ticketById(id)
            return ticket ? { title: named(ticket.title, 'Untitled ticket'), tag: identifierOf(ticket, sync.projects) ?? 'Ticket', icon: 'ticket' } : null
        }
        case 'document': {
            const document = documentById(id)
            return document ? { title: named(document.title, 'Untitled document'), tag: 'Document', icon: 'document' } : null
        }
        case 'folder': {
            const folder = folderById(id)
            return folder ? { title: named(folder.name, 'Untitled folder'), tag: 'Folder', icon: 'folder' } : null
        }
        case 'epic': {
            const epic = epicById(id)
            return epic ? { title: named(epic.name, 'Untitled epic'), tag: 'Epic', icon: 'epic' } : null
        }
        case 'sprint': {
            const sprint = sprintById(id)
            return sprint ? { title: named(sprint.name, 'Untitled sprint'), tag: 'Sprint', icon: 'sprint' } : null
        }
        case 'milestone': {
            const milestone = milestoneById(id)
            return milestone ? { title: named(milestone.name, 'Untitled milestone'), tag: 'Milestone', icon: 'milestone' } : null
        }
        case 'view': {
            const view = savedViewById(id)
            return view ? { title: named(view.name, 'Untitled view'), tag: 'View', icon: 'views' } : null
        }
        case 'link': {
            const url = pin.url ?? ''
            let host = ''
            try {
                host = new URL(url).hostname
            } catch {
                // Shown as written.
            }
            return { title: pin.title?.trim() || host || url, tag: 'Link', icon: 'arrow-up-right' }
        }
    }
    return null
}

const byName = <T extends { name: string; id: string }>(a: T, b: T) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)

/** What a project has to pin: its few plans first, then tickets and documents, newest
 *  change first. */
export function pinnable(projectId: string): Pin[] {
    const plans: Pin[] = [
        ...milestonesForProject(projectId).toSorted(byName).map((row) => ({ type: 'milestone', id: row.id })),
        ...epicsForProject(projectId).toSorted(byName).map((row) => ({ type: 'epic', id: row.id })),
        ...sprintsForProject(projectId).toSorted(byName).map((row) => ({ type: 'sprint', id: row.id })),
        ...foldersForProject(projectId)
            .toSorted((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.id < b.id ? -1 : 1))
            .map((row) => ({ type: 'folder', id: row.id })),
        ...sync.savedViews.filter((view) => view.project_id === projectId).map((row) => ({ type: 'view', id: row.id })),
    ]
    const dated = [
        ...ticketsOfProject(projectId).map((row) => ({ pin: { type: 'ticket', id: row.id } as Pin, at: row.updated_at })),
        ...sync.documents.filter((row) => row.project_id === projectId).map((row) => ({ pin: { type: 'document', id: row.id } as Pin, at: row.updated_at })),
    ]
    return [...plans, ...dated.toSorted((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : 0)).map((row) => row.pin)]
}

/** The page a pin opens; null for a link (opened outside) and a folder (a place in its
 *  project's documents, see `revealFolder`). */
export function pinRoute(pin: Pin): string | null {
    const id = encodeURIComponent(resolveId(pin.id ?? ''))
    switch (pin.type) {
        case 'ticket':
            return `/tickets/${id}`
        case 'document':
            return `/documents/${id}`
        case 'epic':
            return `/epics/${id}`
        case 'sprint':
            return `/sprints/${id}`
        case 'milestone':
            return `/milestones/${id}`
        case 'view':
            return `/views/${id}`
    }
    return null
}

/** Whether what a piece points at is still here. */
export function stillThere(piece: Piece): boolean {
    switch (piece.kind) {
        case 'count':
        case 'list':
            return piece.status_id ? sync.statuses.some((status) => status.id === resolveId(piece.status_id!)) : true
        case 'milestone':
        case 'progress':
            return piece.milestone_id ? milestoneById(piece.milestone_id) !== undefined : true
        case 'pin':
            return piece.pin ? faceOf(piece.pin) !== null : true
    }
    return true
}

/** Two pins are the same thing. */
export function samePin(a: Pin | undefined, b: Pin | undefined): boolean {
    if (!a || !b || a.type !== b.type) return false
    return a.type === 'link' ? a.url === b.url && (a.title ?? '') === (b.title ?? '') : resolveId(a.id ?? '') === resolveId(b.id ?? '')
}
