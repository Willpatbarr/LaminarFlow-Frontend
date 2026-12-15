import { apply, cloneBoxes, NotSentYet, wire } from './change'
import { newPieceId, type Box, type Change, type Piece } from './layout'

/*
┌─ dashboard ─────────────────────────────────────
│  the signed-in account's dashboard: the server's copy with this device's unsent edits on top
├─ out ───────────────────────────────────────────
│      DashboardBoard     projects, add/remove/move/look, pieces, join/take/send
│      ServerDashboard    { version, projects } as GET /dashboard and its live event carry them
│      DashboardServer    the two calls a board makes, injectable for tests
│      Failure            later · refused · signedOut
│      storageKey(id)     where a board is kept in this browser
├─ example ───────────────────────────────────────
│      offline: addPiece  →  shows at once, kept, sent when the server answers again
*/
// A port of the Swift app's `DashboardBoard` (DashboardLayout.swift), rule for rule.
//
// The server keeps the dashboard, so every device and any agent working for the person
// share one. A copy is kept in this browser (localStorage, by account) so it shows at once
// on opening and takes edits with no connection. What shows is the server's copy with the
// edits it has not been told about yet made on top. Every tab of the browser reads and
// writes that one copy, so two tabs never save an old layout over a newer one, and an edit
// one tab could not send is sent by whichever tab is open next.

export type ServerDashboard = { version: number; projects: Box[] }

export type Failure = 'later' | 'refused' | 'signedOut'

export class DashboardFailure extends Error {
    readonly kind: Failure
    constructor(kind: Failure) {
        super(`dashboard: ${kind}`)
        this.kind = kind
    }
}

export type DashboardServer = {
    get(): Promise<ServerDashboard>
    change(changes: Change[]): Promise<ServerDashboard>
}

/** An edit waiting to be sent. `key` tells it apart from the same edit made in another tab. */
type Pending = { key: string; change: Change }

type Shared = {
    version: number
    server: Box[]
    /** Edits the server has not answered for, oldest first. */
    pending: Pending[]
}

type Stored = { projects: Box[]; shared?: Shared }

/** The part of `Storage` a board uses. */
export type BoardStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** For tests: a timer the test can drive. */
export type BoardTimer = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

const systemTimer: BoardTimer = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export const STORAGE_PREFIX = 'lf-dashboard-'
export const storageKey = (accountId: string) => `${STORAGE_PREFIX}${accountId}`

/** Most edits sent in one request: the server takes 200. */
const BATCH = 200

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function newKey(): string {
    return crypto.randomUUID()
}

export class DashboardBoard {
    private stored: Stored = { projects: [] }
    private readonly key: string
    private readonly listeners = new Set<() => void>()

    // The connection.
    server: DashboardServer | null = null
    /** Turns an id made on this device into the server's, once there is one. */
    realId: (id: string) => string = (id) => id
    /** Whether what a piece points at is still here: a ticket made offline and then given
     *  up on is not, and an edit pinning it has nothing left to say. */
    stillThere: (piece: Piece) => boolean = () => true
    /** Runs `fn` while no other tab is sending this account's edits. */
    exclusive: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn()

    private sending: Promise<void> | null = null
    private failures = 0
    private retrying: unknown = null

    readonly accountId: string
    private readonly storage: BoardStorage | null
    private readonly timer: BoardTimer

    constructor(
        accountId: string,
        storage: BoardStorage | null = typeof localStorage === 'undefined' ? null : localStorage,
        timer: BoardTimer = systemTimer,
    ) {
        this.accountId = accountId
        this.storage = storage
        this.timer = timer
        this.key = storageKey(accountId)
        this.load()
    }

    // ── reading ─────────────────────────────────────────────────────────────

    get projects(): readonly Box[] {
        return this.stored.projects
    }

    /** Whether this device's layout and the server's have been put together. */
    get joined(): boolean {
        return this.stored.shared !== undefined
    }

    /** Edits still to send. */
    get waiting(): boolean {
        return (this.stored.shared?.pending.length ?? 0) > 0
    }

    /** The server version the shown layout is built on; null before the server was reached. */
    get version(): number | null {
        return this.stored.shared?.version ?? null
    }

    /** Calls `fn` whenever what shows may have changed. Returns how to stop. */
    subscribe(fn: () => void): () => void {
        this.listeners.add(fn)
        return () => void this.listeners.delete(fn)
    }

    private notify() {
        for (const fn of [...this.listeners]) fn()
    }

    // ── keeping it ──────────────────────────────────────────────────────────

    /** The text last read or written: storage that still holds it has nothing new. */
    private lastText: string | null = null

    private read(text: string | null): Stored | null {
        if (!text) return null
        try {
            const parsed = JSON.parse(text) as Stored
            if (!parsed || !Array.isArray(parsed.projects)) throw new Error('not a dashboard')
            return parsed
        } catch {
            // Unreadable: start over, but keep what was there.
            this.storage?.setItem(`${this.key}-unreadable`, text)
            return { projects: [] }
        }
    }

    private load() {
        if (!this.storage) return
        let text: string | null
        try {
            text = this.storage.getItem(this.key)
        } catch {
            return
        }
        if (text === this.lastText) return
        this.lastText = text
        // Nothing saved: an empty dashboard. Only the person puts anything on it.
        this.stored = this.read(text) ?? { projects: [] }
    }

    /** What another tab saved: shown here too. */
    reload() {
        const before = this.stored.projects
        this.load()
        if (!equal(before, this.stored.projects)) this.notify()
    }

    private save() {
        const text = JSON.stringify(this.stored)
        try {
            this.storage?.setItem(this.key, text)
            this.lastText = text
        } catch {
            // A full store: this tab still shows it, and the server still hears of it.
        }
    }

    // ── projects ────────────────────────────────────────────────────────────

    add(project: Box): boolean {
        return this.make({ do: 'add_project', project_id: project.project_id, hue: project.hue, symbol: project.symbol, pieces: project.pieces })
    }

    removeProject(projectId: string): boolean {
        return this.make({ do: 'remove_project', project_id: projectId })
    }

    /** Puts a removed project back where it was. */
    restore(project: Box, at: number): boolean {
        return this.make({
            do: 'add_project',
            project_id: project.project_id,
            hue: project.hue,
            symbol: project.symbol,
            pieces: project.pieces,
            position: at,
        })
    }

    /** Swaps two neighbours (the screen names the one it can see). */
    swapProjects(a: string, b: string): boolean {
        const i = this.projects.findIndex((box) => box.project_id === a)
        const j = this.projects.findIndex((box) => box.project_id === b)
        if (i < 0 || j < 0) return false
        return this.make({ do: 'move_project', project_id: i < j ? b : a, before_project_id: i < j ? a : b })
    }

    setLook(projectId: string, look: { hue?: string; symbol?: string }): boolean {
        return this.make({ do: 'set_project', project_id: projectId, ...look })
    }

    // ── pieces ──────────────────────────────────────────────────────────────

    /** Adds a piece if there is room; its id, or null when the box is too full. */
    addPiece(content: Omit<Piece, 'id'>, projectId: string): string | null {
        const piece = { ...content, id: newPieceId() } as Piece
        return this.make({ do: 'add_piece', project_id: projectId, piece }) ? piece.id : null
    }

    setPiece(pieceId: string, content: Omit<Piece, 'id'>): boolean {
        return this.make({ do: 'set_piece', piece: { ...content, id: pieceId } as Piece })
    }

    removePiece(pieceId: string): boolean {
        return this.make({ do: 'remove_piece', piece_id: pieceId })
    }

    movePieceEarlier(pieceId: string, projectId: string): boolean {
        const pieces = this.projects.find((box) => box.project_id === projectId)?.pieces ?? []
        const index = pieces.findIndex((piece) => piece.id === pieceId)
        if (index <= 0) return false
        return this.make({ do: 'move_piece', piece_id: pieceId, position: index - 1 })
    }

    /** Every edit made here goes through this; false when it did not apply. */
    private make(change: Change): boolean {
        // Another tab may have saved since this one last read: build on that.
        this.load()
        const next = cloneBoxes(this.stored.projects)
        if (!apply(change, next)) return false
        if (equal(next, this.stored.projects)) return true
        this.stored.projects = next
        this.stored.shared?.pending.push({ key: newKey(), change })
        this.save()
        this.notify()
        this.send()
        return true
    }

    // ── the server's copy ───────────────────────────────────────────────────

    /** The first time the server is reached: its dashboard, with any project set up only on
     *  this device before then added to it. */
    join(got: ServerDashboard) {
        this.load()
        if (this.stored.shared) return
        const own = this.stored.projects.filter((box) => !got.projects.some((theirs) => theirs.project_id === box.project_id))
        this.stored.shared = {
            version: got.version,
            server: got.projects,
            pending: own.map((box) => ({
                key: newKey(),
                change: { do: 'add_project', project_id: box.project_id, hue: box.hue, symbol: box.symbol, pieces: box.pieces } as Change,
            })),
        }
        this.show()
    }

    /** A copy from the server: an answer, or news of a change made elsewhere. One older than
     *  the one held is ignored. */
    take(got: ServerDashboard) {
        this.load()
        const held = this.stored.shared
        if (!held || got.version < held.version) return
        held.version = got.version
        held.server = got.projects
        this.show()
    }

    private show() {
        const shared = this.stored.shared
        if (!shared) return
        const next = cloneBoxes(shared.server)
        // One already answered for but not heard of yet is there already, and is skipped.
        for (const { change } of shared.pending) apply(change, next)
        const changed = !equal(next, this.stored.projects)
        this.stored.projects = next
        this.save()
        if (changed) this.notify()
    }

    /** Sends the waiting edits, oldest first, one request at a time. */
    send() {
        if (this.sending || !this.waiting || !this.server) return
        this.sending = this.exclusive(() => this.drain())
            .catch((error) => {
                console.error('could not send the dashboard', error)
                return false
            })
            .then((emptied) => {
                this.sending = null
                // An edit made while the last of the list was on its way is sent now.
                if (emptied && this.waiting) this.send()
            })
    }

    /** The sending under way, for tests. */
    async sent(): Promise<void> {
        while (this.sending) await this.sending
    }

    /** True when it stopped because nothing was left to send; false when it is waiting
     *  (for a retry, a sign-in, or a real id). */
    private async drain(): Promise<boolean> {
        let most = BATCH
        for (;;) {
            // Inside the lock: what another tab sent meanwhile is gone from the list.
            this.load()
            const server = this.server
            const shared = this.stored.shared
            if (!server || !shared) return false
            if (shared.pending.length === 0) return true

            const batch: Pending[] = []
            const wired: Change[] = []
            let dropped = false
            for (const entry of shared.pending.slice(0, most)) {
                try {
                    wired.push(wire(entry.change, this.realId))
                    batch.push(entry)
                } catch (error) {
                    if (!(error instanceof NotSentYet)) throw error
                    // It points at something made here that the server has not got yet. Wait
                    // for that to be sent; if it is gone, there is nothing to say any more.
                    if (batch.length === 0 && !this.stillThere(error.piece)) {
                        shared.pending.shift()
                        dropped = true
                        this.show()
                    }
                    break
                }
            }
            if (batch.length === 0) {
                if (dropped) continue
                return false
            }

            try {
                const got = await server.change(wired)
                this.failures = 0
                // What was added while it was away is behind these.
                this.forget(batch)
                this.take(got)
            } catch (error) {
                const kind = error instanceof DashboardFailure ? error.kind : 'later'
                if (kind === 'refused' && batch.length > 1) {
                    // One of them is bad: find it by sending them singly.
                    most = 1
                } else if (kind === 'refused') {
                    this.forget(batch)
                    this.show()
                } else if (kind === 'signedOut') {
                    return false
                } else {
                    this.failures += 1
                    this.retry(Math.min(5 * this.failures, 60) * 1000)
                    return false
                }
            }
        }
    }

    private forget(batch: Pending[]) {
        this.load()
        const shared = this.stored.shared
        if (!shared) return
        const keys = new Set(batch.map((entry) => entry.key))
        shared.pending = shared.pending.filter((entry) => !keys.has(entry.key))
        this.save()
    }

    private retry(ms: number) {
        if (this.retrying !== null) this.timer.clear(this.retrying)
        this.retrying = this.timer.set(() => {
            this.retrying = null
            this.send()
        }, ms)
    }

    /** Stops what is waiting to run: the account signed out, or the page is going. */
    stop() {
        if (this.retrying !== null) this.timer.clear(this.retrying)
        this.retrying = null
        this.server = null
    }
}
