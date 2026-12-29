import { createEffect, createSignal, onCleanup, untrack } from 'solid-js'

import type { Hue } from '@/components/ui/StatusPill'
import { onBackLive, onGithubEvent, type GithubEvent } from '@/sync'

import { readProjectStatus, readTicketStatus, type CI, type Pull, type Result, type Run, type Summary, type TicketStatus } from './api'

/*
┌─ github ────────────────────────────────────────
│  a ticket's pull requests and CI: asking, keeping up, and the words for them
├─ out ───────────────────────────────────────────
│      createTicketStatus(id)       { data, failed } for the ticket page
│      createProjectStatus(id)      { of(ticketId) } for a board, in one request
│      ciLook · runLook             the pill: label, hue, filled or ring
│      pullLabel                    '#142 open'
*/
// Not synced and not stored on this device: asked for on opening, when the tab is
// shown again, when the connection returns, and when the feed says GitHub changed.

// The server announces the tickets of one poll one after another: read once for them all.
const EVENT_SETTLE_MS = 250

type Look = { label: string; hue: Hue; active: boolean }

const CI_LOOK: Record<Exclude<CI, 'none'>, Look> = {
    running: { label: 'CI running', hue: 'amber', active: false },
    passed: { label: 'CI passed', hue: 'green', active: true },
    failed: { label: 'CI failed', hue: 'rust', active: true },
    cancelled: { label: 'CI cancelled', hue: 'slate', active: false },
}

/** Nothing for a commit with no runs, or for a word this client does not know yet. */
export const ciLook = (ci: CI): Look | undefined => (ci === 'none' ? undefined : CI_LOOK[ci])

// The conclusions the server counts as a failure (github.Failed).
const FAILED = new Set(['failure', 'timed_out', 'startup_failure', 'action_required'])

const sentence = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).replaceAll('_', ' ')

/** One workflow run. A word GitHub adds later is shown as GitHub says it. */
export function runLook(run: Pick<Run, 'status' | 'conclusion'>): Look {
    if (run.status !== 'completed') return { label: run.status === 'in_progress' ? 'Running' : sentence(run.status), hue: 'amber', active: false }
    const conclusion = run.conclusion ?? 'finished'
    if (conclusion === 'success') return { label: 'Passed', hue: 'green', active: true }
    if (FAILED.has(conclusion)) return { label: conclusion === 'failure' ? 'Failed' : sentence(conclusion), hue: 'rust', active: true }
    return { label: sentence(conclusion), hue: 'slate', active: false }
}

export const pullLabel = (pull: Pick<Pull, 'ref' | 'state'>) => `#${pull.ref} ${pull.state}`

function createStatus<T>(id: () => string | null, read: (id: string) => Promise<Result<T>>, concerns: (event: GithubEvent, id: string) => boolean) {
    const [data, setData] = createSignal<T | null>(null)
    const [failed, setFailed] = createSignal(false)
    let latest = 0
    let loading = 0

    async function reload() {
        const asked = untrack(id)
        if (!asked) return
        const turn = ++latest
        loading++
        const result = await read(asked).finally(() => loading--)
        if (turn !== latest) return
        // What was last read stays on screen when a later read fails.
        if (result.ok) setData(() => result.data)
        setFailed(!result.ok)
    }

    createEffect(id, (now) => {
        // An answer still on its way is for the one before.
        latest++
        setData(null)
        setFailed(false)
        if (!now) return
        void reload()
        const shown = () => {
            if (document.visibilityState !== 'hidden') void reload()
        }
        document.addEventListener('visibilitychange', shown)
        onCleanup(() => document.removeEventListener('visibilitychange', shown))
    })

    onBackLive(
        () => void reload(),
        () => loading > 0,
    )

    let settle: ReturnType<typeof setTimeout> | undefined
    const off = onGithubEvent((event) => {
        const now = untrack(id)
        if (!now || !concerns(event, now)) return
        clearTimeout(settle)
        settle = setTimeout(() => void reload(), EVENT_SETTLE_MS)
    })
    onCleanup(() => {
        off()
        clearTimeout(settle)
        latest++
    })

    return { data, failed }
}

/** `id` is null while the ticket has no id the server knows. */
export const createTicketStatus = (id: () => string | null) =>
    createStatus<TicketStatus>(id, readTicketStatus, (event, ticketId) => event.ticketId === ticketId)

// Quiet when it cannot be read: a board is not about GitHub, and the ticket's page says so.
export function createProjectStatus(id: () => string | null) {
    const { data } = createStatus<Map<string, Summary>>(
        id,
        async (projectId) => {
            const result = await readProjectStatus(projectId)
            return result.ok ? { ok: true, data: new Map(result.data.items.map((item) => [item.ticket_id, item])) } : result
        },
        (event, projectId) => event.projectId === projectId,
    )
    return { of: (ticketId: string): Summary | undefined => data()?.get(ticketId) }
}
