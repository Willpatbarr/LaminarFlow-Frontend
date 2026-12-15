import { createSignal, onSettled, type Accessor } from 'solid-js'

import { api } from '@/api/client'
import { classify } from '@/api/errors'
import { onDashboardSignal, resolveId } from '@/sync'

import { DashboardBoard, DashboardFailure, storageKey, type DashboardServer, type ServerDashboard } from './board'
import { stillThere } from './facts'
import type { Box, Change } from './layout'

/*
┌─ dashboard ─────────────────────────────────────
│  the board for the signed-in account, kept in step with the server for as long as it is open
├─ out ───────────────────────────────────────────
│      boardFor(accountId)      the account's one board (every screen of this tab shares it)
│      liveServer               GET /dashboard and POST /dashboard/changes, answers sorted into Failure
│      connect(board)           live updates, reconnects, other tabs; asks the server once more
│      useBoard(accountId)      a Solid accessor over the board's projects
*/
// A port of the Swift app's DashboardSync.swift. A newer copy from the change feed is shown
// (another tab, another device, an agent), a reconnect asks again, and anything else on the
// feed may have given a row made here its real id, so waiting edits are tried again.

function asServer(body: { version: number; projects: unknown[] }): ServerDashboard {
    return { version: body.version, projects: body.projects as Box[] }
}

export const liveServer: DashboardServer = {
    async get() {
        let result
        try {
            result = await api.GET('/api/v1/dashboard')
        } catch {
            throw new DashboardFailure('later')
        }
        // A server from before dashboards were kept there answers 404: later, and the layout
        // stays on this device until it is updated.
        if (!result.data) throw new DashboardFailure('later')
        return asServer(result.data)
    },
    async change(changes: Change[]) {
        let result
        try {
            result = await api.POST('/api/v1/dashboard/changes', { body: { changes: changes as never } })
        } catch {
            throw new DashboardFailure('later')
        }
        if (result.data) return asServer(result.data.dashboard)
        // As the Swift app sorts them: 401 is the session, 400 and 422 will never work, and
        // anything else (a 5xx, a 404 from a server that has no dashboards yet) may later.
        const kind = classify(result.response)
        throw new DashboardFailure(kind === 'unauthorized' ? 'signedOut' : kind === 'validation' ? 'refused' : 'later')
    },
}

const boards = new Map<string, DashboardBoard>()

/** The account's one board: every screen shows and changes the same one, so a screen never
 *  saves an old layout over a newer one. */
export function boardFor(accountId: string): DashboardBoard {
    let board = boards.get(accountId)
    if (!board) {
        board = new DashboardBoard(accountId)
        boards.set(accountId, board)
    }
    return board
}

/** For tests: forget every board held in memory. */
export function forgetBoards() {
    for (const board of boards.values()) board.stop()
    boards.clear()
    connected.clear()
}

/** Runs `fn` while no other tab of this browser is sending the same account's edits. */
function exclusiveFor(accountId: string) {
    return <T,>(fn: () => Promise<T>): Promise<T> => {
        const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
        return locks ? (locks.request(`lf-dashboard-send-${accountId}`, fn) as Promise<T>) : fn()
    }
}

/** Asks the server for the dashboard, then sends what it has not been told. */
export async function refresh(board: DashboardBoard) {
    const server = board.server
    if (!server) return
    let got: ServerDashboard
    try {
        got = await server.get()
    } catch {
        return
    }
    if (board.joined) board.take(got)
    else board.join(got)
    board.send()
}

const connected = new Set<DashboardBoard>()

/** Keeps this board and the server's the same for as long as the page runs. Calling it
 *  again only asks the server again. */
export function connect(board: DashboardBoard, server: DashboardServer = liveServer) {
    if (!connected.has(board)) {
        connected.add(board)
        board.server = server
        board.realId = resolveId
        board.stillThere = stillThere
        board.exclusive = exclusiveFor(board.accountId)
        onDashboardSignal((signal) => {
            if (!board.server) return
            if (signal.type === 'changed') board.take(asServer(signal.dashboard))
            else if (signal.type === 'reconnected') void refresh(board)
            else if (board.waiting) board.send()
        })
        if (typeof window !== 'undefined') {
            // Another tab saved: show what it did, and send what it left behind.
            window.addEventListener('storage', (event) => {
                if (event.key !== null && event.key !== storageKey(board.accountId)) return
                board.reload()
                if (board.waiting) board.send()
            })
        }
    } else if (!board.server) {
        board.server = server
    }
    void refresh(board)
}

/** The account's board as the screen reads it: `projects` follows every change, from here
 *  or from anywhere else. Connects on mount. */
export function useBoard(accountId: string): { board: DashboardBoard; projects: Accessor<readonly Box[]> } {
    const board = boardFor(accountId)
    const [projects, setProjects] = createSignal<readonly Box[]>(board.projects, { equals: false })
    onSettled(() => {
        connect(board)
        setProjects(board.projects)
        return board.subscribe(() => setProjects(board.projects))
    })
    return { board, projects }
}
