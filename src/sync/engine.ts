import { classify } from '@/api/errors'

import type { EntityTables, SyncDb, SyncTx } from './db'
import { ENTITIES, rulesFor } from './entities'
import { savedViewEntity } from './entities/savedView'
import {
    createRemote,
    ListFailure,
    type AnyEvent,
    type AnyOutcome,
    type ServerState,
    type SyncApi,
} from './remote'
import type { SendLock } from './sendLock'
import {
    isTempId,
    newIdempotencyKey,
    newTempId,
    type BoardFields,
    type Doc,
    type DocFields,
    type EntityArchives,
    type EntityConflicts,
    type EntityCreates,
    type EntityFields,
    type EntityName,
    type EntityRows,
    type EntryError,
    type Epic,
    type EpicFields,
    type Label,
    type LabelFields,
    type Milestone,
    type MilestoneFields,
    type Sprint,
    type SprintFields,
    type NewDoc,
    type NewStatus,
    type SavedView,
    type Status,
    type StatusFields,
    type NewTicket,
    type OutboxEntry,
    type Ticket,
    type TicketFields,
} from './types'

/*
╔═ engine.ts ═══════════════════════════════════════════════════════════════════════════
║  sync · the rules: what a user action writes locally, and how it reaches the server
╠═ declares ════════════════════════════════════════════════════════════════════════════
║      createSyncEngine   start/stop, hydrate, create/update/archive/unarchive for any registered
║                         entity (and the ticket and document spellings of them), retry/discard/
║                         keepAsNew/resume, applyRemote (one event from the change feed)
║      Timer, Connectivity   the two things it needs from the outside world
╠═ reached from ════════════════════════════════════════════════════════════════════════
║      store.ts (the app, and the socket it owns), engine tests, the real-backend integration test (LAM-72)
╚═══════════════════════════════════════════════════════════════════════════════════════
*/
// No Solid and no DOM in here, on purpose: everything it touches arrives as an
// argument, so a test can hand it a fake clock and a fake network status and
// run it in plain Node.
//
// ANY ENTITY (LAM-125). Nothing here knows what a ticket or a document is. An
// entry names its `entity` and the engine asks that entity's rules (./entities)
// for the few things that differ: which fields are the user's, what a row looks
// like before the server has seen it, what a 409 means, how to talk to the
// endpoints. One outbox carries them all; its order is kept per `entity_id`
// (ids are unique across entities, temporary ones included), so a parked
// document blocks that document and nothing else. To add an entity, register it
// (./entities/index.ts); this file does not change.
//
// THE MODEL. The row on screen is always "the server's copy, with the outbox
// entries for that entity replayed on top" (`rebuild`). A user action only ever
// appends to (or amends) the outbox and rebuilds; an answer from the server
// only ever replaces the server's copy, removes the entry it answers, and
// rebuilds. Nothing else writes a row, which is why an optimistic edit
// cannot be lost by a refresh and a refresh cannot be lost by an edit.
//
// ONE WORKER. Hydration and sending both happen inside a single loop (`pass`),
// one send at a time. While the lists are on the wire, creates and edits still
// go out (LFW-95: a big workspace is slow to list), and every row they land on is
// noted in `landed`: an older list neither overwrites nor removes those. Archives
// and restores wait for the list to be applied, so it cannot undo them.
//
// REMOTE EVENTS (LAM-68) go through that same worker. `applyRemote` only queues;
// the worker applies the queue between requests and after a hydration, never
// during one. That ordering is what keeps the feed and the other two writers
// from undoing each other: an event that arrives while a list is on the wire is
// applied on top of the list, by version, instead of being overwritten by it
// (or having its brand-new ticket removed as "missing from the list"); and one
// that arrives while a create is on the wire waits for the answer, so it finds
// the ticket under its real id instead of making a second row beside the
// temporary one.

export type Timer = {
    now(): number
    set(fn: () => void, ms: number): unknown
    clear(handle: unknown): void
}

export type Connectivity = {
    isOnline(): boolean
    /** Calls `fn` each time the network comes back. Returns the unsubscribe. */
    onOnline(fn: () => void): () => void
    /** Calls `fn` each time the browser reports the network gone. Returns the
     *  unsubscribe. The browser's word is taken over any socket's. */
    onOffline(fn: () => void): () => void
}

export const systemTimer: Timer = {
    now: () => Date.now(),
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export const alwaysOnline: Connectivity = {
    isOnline: () => true,
    onOnline: () => () => {},
    onOffline: () => () => {},
}

export type Backoff = { baseMs: number; maxMs: number }

export const DEFAULT_BACKOFF: Backoff = { baseMs: 1_000, maxMs: 60_000 }

export type EngineDeps = {
    db: SyncDb
    api: SyncApi
    /** Whose data this is. Decides whether a 409 is the echo of our own write. */
    accountId: string
    timer?: Timer
    connectivity?: Connectivity
    /** Keeps two tabs from sending the outbox they share at once. Without one
     *  this engine sends whenever it can. */
    sendLock?: SendLock
    backoff?: Backoff
    /** Makes the temporary id for something created locally; `prefix` is the
     *  entity's own (`tmp_` for tickets). */
    newId?: (prefix: string) => string
    /** Makes the `Idempotency-Key` for a create. */
    newKey?: () => string
}

export type EngineStatus = {
    /** How the most recent hydration went. */
    hydration: 'idle' | 'running' | 'done' | 'failed'
    /** True once any hydration has succeeded since `start()`. */
    hydrated: boolean
    /** True after a 401: nothing is sent until `resume()`. */
    paused: boolean
    /** Set while the last hydration failed for a reason a retry may fix. */
    hydrationFailure: 'network' | 'server' | null
}

export type SyncChange = {
    /** A locally created ticket got its real id. Listeners that hold the old
     *  id (a selection, a URL) swap it for the new one. */
    swap?: { from: string; to: string }
}

/** What an edit knows about where it started. */
export type UpdateOptions = {
    /** The row's version when the user began this edit (an autosaved field's
     *  `context.base`). Sent as `If-Match` instead of the version the row has by
     *  the time the write is queued, so a change that landed in between is a
     *  conflict rather than being overwritten. Without it the edit is made on
     *  the row as it stands. */
    base?: number | null
    /** The values the patched fields had when the edit began (an autosaved
     *  field's `context.from`, keyed by field). With `base` they let a 409 tell a
     *  field someone else changed from one nobody touched. Without it the row's
     *  value at queue time is used. */
    was?: Record<string, unknown>
}

export type SyncEngine = {
    /** Hydrates, then drains the outbox, and keeps draining as things are
     *  queued. An engine is used once: start it, stop it, make another. */
    start(): void
    /** Stops sending and listening. Resolves once nothing more will be written
     *  to the database, so it is safe to clear it afterwards. A request already
     *  on the wire is abandoned, not awaited. */
    stop(): Promise<void>
    /** Resolves when the worker has nothing it can do right now. For tests,
     *  and for callers that want to wait for a hydration they asked for. */
    idle(): Promise<void>
    /** Pulls every list from the server. Resolves true if it was applied. */
    hydrate(): Promise<boolean>
    /** Lists the saved views alone again: for a server whose change feed never
     *  mentions them (LFW-71; newer ones do, LFW-128). Does nothing while offline or
     *  paused; a failure is not reported, the next call asks again. */
    refreshSavedViews(): void
    status(): EngineStatus
    /** The four writes, for any registered entity. Each shows its result in the
     *  local row at once and queues the request; see the ticket spellings
     *  below for what each resolves with. */
    create<N extends EntityName>(entity: N, input: EntityCreates[N]): Promise<EntityRows[N]>
    update<N extends EntityName>(entity: N, id: string, patch: Partial<EntityFields[N]>, options?: UpdateOptions): Promise<boolean>
    archive<N extends EntityName>(entity: N, id: string, ...payload: ArchiveArgs<N>): Promise<boolean>
    unarchive<N extends EntityName>(entity: N, row: EntityRows[N]): Promise<string | null>

    createTicket(ticket: NewTicket): Promise<Ticket>
    /** Resolves false if there is no such local ticket. A patch that changes
     *  nothing queues nothing. */
    updateTicket(id: string, patch: Partial<TicketFields>, options?: UpdateOptions): Promise<boolean>
    archiveTicket(id: string): Promise<boolean>
    /** The ticket as it was when it was archived here, every edit made before
     *  that included. Null for one this run has not archived. */
    archivedTicket(id: string): Ticket | null
    /** Undoes an archive. `ticket` is the row as it was before it was archived.
     *  If the archive has not reached the server it is simply withdrawn;
     *  otherwise an unarchive is queued and the row comes back at once.
     *  Resolves with the id the ticket has now (a ticket whose create was
     *  withdrawn by the archive is created again, under a new temporary id),
     *  or null when there is nothing to undo. */
    unarchiveTicket(ticket: Ticket): Promise<string | null>

    createLabel(label: EntityCreates['label']): Promise<Label>
    updateLabel(id: string, patch: Partial<LabelFields>): Promise<boolean>
    /** Deletes a label; it leaves every ticket that has it. */
    deleteLabel(id: string): Promise<boolean>

    createEpic(epic: EntityCreates['epic']): Promise<Epic>
    updateEpic(id: string, patch: Partial<EpicFields>): Promise<boolean>
    /** Deletes an epic; its tickets stay, with no epic. */
    deleteEpic(id: string): Promise<boolean>
    createSprint(sprint: EntityCreates['sprint']): Promise<Sprint>
    updateSprint(id: string, patch: Partial<SprintFields>): Promise<boolean>
    /** Deletes a sprint; its tickets stay, out of it. */
    deleteSprint(id: string): Promise<boolean>
    createMilestone(milestone: EntityCreates['milestone']): Promise<Milestone>
    updateMilestone(id: string, patch: Partial<MilestoneFields>): Promise<boolean>
    /** Deletes a milestone; its tickets stay, with no milestone. */
    deleteMilestone(id: string): Promise<boolean>

    createStatus(status: NewStatus): Promise<Status>
    updateStatus(id: string, patch: Partial<StatusFields>): Promise<boolean>
    /** Deletes a status. `moveTo` is where the tickets that still use it go: a
     *  status of the same team, or null when none does (the server refuses a
     *  null while tickets, archived ones too, use it). */
    deleteStatus(id: string, moveTo: string | null): Promise<boolean>

    /** Reads one board from the server and takes it as the server's copy, as the
     *  feed's `board.updated` would. Resolves false when it could not be read. */
    refreshBoard(id: string): Promise<boolean>

    /** Changes a board's name or columns (rename, hide or show, reorder, map statuses).
     *  `patch` replaces `columns` whole, so pass every column. */
    updateBoard(id: string, patch: Partial<BoardFields>): Promise<boolean>

    createDocument(document: NewDoc): Promise<Doc>
    updateDocument(id: string, patch: Partial<DocFields>, options?: UpdateOptions): Promise<boolean>
    archiveDocument(id: string): Promise<boolean>
    /** As `archivedTicket`. */
    archivedDocument(id: string): Doc | null
    unarchiveDocument(document: Doc): Promise<string | null>
    /** Sends a parked entry again. For a conflict this means "mine wins": it is
     *  resent against the server's current version. False if there is no such
     *  entry or it is on the wire. */
    retry(entryId: number): Promise<boolean>
    /** Drops an entry and everything queued behind it for the same entity (it
     *  was all built on top of it), and puts the local row back to the
     *  server's copy. False if there is no such entry or it is on the wire. */
    discard(entryId: number): Promise<boolean>
    /** "Keep theirs" for a parked edit: the fields that collided take the
     *  server's value and the rest of the edit (fields nobody else changed) is
     *  sent again on their version. With nothing left to send, or when the
     *  entry does not say which fields collided, it is `discard`. False if there
     *  is no such entry or it is on the wire. Resolves `kept` true when part of
     *  the edit was kept (LFW-84). */
    keepTheirs(entryId: number): Promise<{ found: boolean; kept: boolean }>
    /** For a parked edit that lost to someone else's change: makes a new
     *  one of the same entity, filed in the same place, out of the user's version (the row as it
     *  stands, later edits queued behind the conflict included), then resolves
     *  the original exactly as `discard` does. All in one transaction, so there
     *  is never a moment with the edit gone and no copy of it. Resolves with
     *  the new ticket's (temporary) id; null if there is no such entry, it is
     *  on the wire, or it is not an edit in conflict - an archive has no
     *  version of the user's to keep. */
    keepAsNew(entryId: number): Promise<string | null>
    /** After a 401 has been dealt with (the user signed in again): un-parks
     *  every `unauthorized` entry and carries on. */
    resume(): Promise<void>
    /** Tries everything that was waiting out a backoff right now: the entries,
     *  and the hydration if it failed. For a "Retry now" button. Does nothing
     *  while paused (a 401 needs `resume()`, not a retry). */
    retryNow(): void
    /** Applies one frame of the change feed (`unknown`: it comes off the wire).
     *  Resolves true if it changed the local data; false for an echo of our own
     *  write, a stale or out-of-order frame, a type or shape it does not
     *  understand, or an engine that has stopped. Never rejects on a bad frame. */
    applyRemote(event: unknown): Promise<boolean>
    /** Takes a new name for a team or project (LAM-149): a rename the user just made, or
     *  `team.updated` / `project.updated` from the feed. Only the name is taken, and a
     *  project's `key` when one is given, so nothing else of the row moves. Resolves true
     *  if a row changed. An id the store does not hold is left alone here; the feed's
     *  frame inserts it (LAM-199). */
    setContextName(kind: 'team' | 'project', id: string, name: string, key?: string | null): Promise<boolean>
    subscribe(listener: (change: SyncChange) => void): () => void
}

type Rows = EntityTables<any>

/** A queued `project.deleted` frame: the project's id, and its team. */
type ProjectGone = { projectGone: string; teamId: string | null }
// A ticket put in a sprint or taken out of it, as the change feed says it.
type SprintMove = { sprintMoved: string; ticketId: string; joined: boolean }

/** An archive's payload, as the rest arguments of the call: none for an entity
 *  whose archive carries nothing, one for one whose archive says more. */
type ArchiveArgs<N extends EntityName> = EntityArchives[N] extends null ? [] : [payload: EntityArchives[N]]

// How a deleted epic / milestone / label / sprint leaves a ticket (or a ticket's
// queued write). Returns the same object when there is nothing to clear.
type Filed = { epic_id?: string | null; milestone_id?: string | null; label_ids?: string[]; sprint_ids?: string[] }
type Release = <T extends Filed>(ticket: T, gone: string) => T
const RELEASES: Record<'epic' | 'milestone' | 'label' | 'sprint', Release> = {
    epic: (ticket, gone) => (ticket.epic_id === gone ? { ...ticket, epic_id: null } : ticket),
    milestone: (ticket, gone) => (ticket.milestone_id === gone ? { ...ticket, milestone_id: null } : ticket),
    label: (ticket, gone) =>
        ticket.label_ids?.includes(gone) ? { ...ticket, label_ids: ticket.label_ids.filter((id) => id !== gone) } : ticket,
    sprint: (ticket, gone) =>
        ticket.sprint_ids?.includes(gone) ? { ...ticket, sprint_ids: ticket.sprint_ids.filter((id) => id !== gone) } : ticket,
}

// What names a document folder: a document by `folder_id`, a folder by `parent_id`
// (the folder it is inside). A deleted folder leaves both one level up, in its own
// parent; a folder made here leaves both naming its temporary id until it is answered.
type InFolder = { folder_id?: string | null; parent_id?: string | null }
const FOLDER_REFS = [
    ['document', 'folder_id'],
    ['document_folder', 'parent_id'],
] as const

/** The temporary folder id a queued write names, if any: it waits for that create. */
function waitsForFolder(entry: OutboxEntry): boolean {
    if (entry.kind !== 'create' && entry.kind !== 'update') return false
    const payload = entry.payload as InFolder
    const ref = entry.entity === 'document' ? payload.folder_id : entry.entity === 'document_folder' ? payload.parent_id : null
    return !!ref && isTempId(ref)
}

export function createSyncEngine(deps: EngineDeps): SyncEngine {
    const { db, accountId } = deps
    const remote = createRemote(deps.api)
    const timer = deps.timer ?? systemTimer
    const connectivity = deps.connectivity ?? alwaysOnline
    const backoff = deps.backoff ?? DEFAULT_BACKOFF
    const newId = deps.newId ?? newTempId
    const newKey = deps.newKey ?? newIdempotencyKey

    let phase: 'new' | 'running' | 'stopped' = 'new'
    let paused = false
    let hydration: EngineStatus['hydration'] = 'idle'
    let hydrated = false
    // Why the last hydration failed, for the screen: no answer at all, or the
    // server's trouble. A 401 is not recorded here - it pauses the engine.
    let hydrationFailure: EngineStatus['hydrationFailure'] = null

    let hydrateWanted = false
    let hydrateWaiters: ((applied: boolean) => void)[] = []
    let hydrateFailures = 0
    let hydrateRetryAt = 0
    let savedViewsWanted = false

    // The entry on the wire. A queued edit may be folded into an entry that
    // has not been sent, never into this one.
    let inFlight: number | null = null
    // A request that got no response says nothing about the entry and
    // everything about the network, so that backoff is shared by all entries.
    let networkFailures = 0
    let networkRetryAt = 0
    // A 5xx is about one entry: only that entry waits. entry id -> not before.
    const waits = new Map<number, number>()

    // Frames waiting for the worker, in arrival order.
    // `project.deleted` goes through the same queue as row frames, so the frames the server sent
    // before it (its documents moving to the team, a last edit of one of its tickets) are applied
    // first and cannot bring back a row it took away.
    let remoteQueue: { event: AnyEvent | ProjectGone | SprintMove; resolve: (changed: boolean) => void }[] = []
    // Things archived by someone else, and the version they were archived at.
    // Events are not ordered across writers, so an update at version 2 can still
    // arrive after the archive at 3, and with the server's copy deleted there
    // would be nothing to tell it is stale. Anything at or below this version is;
    // an unarchive is above it and clears it. A few bytes per archived row
    // for the length of the session.
    const buried = new Map<string, number>()
    // The frame that buried an id, kept only for an entity with `revives`: whether a later frame
    // brings the id back depends on what the deleted one said (LFW-128). Our own archive leaves
    // none, so nothing brings back what was deleted here.
    const buriedBy = new Map<string, unknown>()

    // What each row archived here held when it went: the local row at first, then
    // the server's copy once the archive is answered (an edit ahead of it may have
    // been merged with someone else's). An undo restores this, not the caller's
    // copy, which can be older (LFW-92). Kept like `buried`.
    const lastSeen = new Map<string, EntityRows[EntityName]>()

    let working: Promise<void> | null = null
    let again = false
    let wake: unknown = null
    let offOnline = () => {}

    // Resolves when the engine stops, so an await on the network can be
    // abandoned instead of holding up `stop()` for as long as a dead
    // connection takes to time out.
    let halt = () => {}
    const halted = new Promise<null>((resolve) => {
        halt = () => resolve(null)
    })

    const listeners = new Set<(change: SyncChange) => void>()

    function notify(change: SyncChange = {}) {
        for (const listener of listeners) {
            try {
                listener(change)
            } catch (error) {
                console.error('a sync listener failed', error)
            }
        }
    }

    const isRunning = () => phase === 'running'

    function delay(failures: number) {
        return Math.min(backoff.maxMs, backoff.baseMs * 2 ** (failures - 1))
    }

    const stamp = () => new Date(timer.now()).toISOString()

    // ── the local row ───────────────────────────────────────────────────────

    const tables = (tx: SyncTx, entity: EntityName) => tx.entity(entity) as Rows

    // The only function that writes the rows tables. See THE MODEL above.
    async function rebuild(tx: SyncTx, entity: EntityName, id: string) {
        const rules = rulesFor(entity)
        const { rows, server } = tables(tx, entity)
        let row = (await server.get(id)) ?? null
        const existing = await rows.get(id)

        // Whether the queue so far has an entry that is waiting for a person.
        let parked = false
        for (const entry of await tx.outbox.forEntity(id)) {
            parked ||= entry.state === 'conflict' || entry.state === 'failed'
            const by = { at: entry.created_at, accountId }
            if (entry.kind === 'create') {
                row = rules.fromCreate(id, entry.payload, by)
            } else if (entry.kind === 'update') {
                // No server copy to start from (it was dropped while this edit
                // was parked): the row as it stands is the next best base. An
                // unsent edit never makes its row disappear.
                const base = row ?? existing
                if (base) row = rules.edit(base, entry.payload, by)
            } else if (entry.kind === 'unarchive') {
                // It is back as it was, until the server answers.
                row = rules.restore(entry.payload, by)
            } else {
                // An archive hides the row until the server has agreed. But
                // one whose queue is waiting for a person - this archive
                // was refused or collided, or an edit before it was - must stay
                // reachable: its page is where the user is told so and decides.
                row = parked ? (row ?? existing ?? null) : null
            }
        }

        if (row) await rows.put(row)
        else await rows.delete(id)
        return row
    }

    // ── user actions ────────────────────────────────────────────────────────

    function blank() {
        return {
            state: 'pending' as const,
            attempts: 0,
            error: null,
            conflict: null,
            created_at: stamp(),
        }
    }

    // Versions this client's own writes moved a row past: `from → to`, per row.
    // An edit that began on `from` and is saved after our own save was answered
    // started from our own write, not from someone else's.
    // `sent` is what that write held, which is what the fields were afterwards.
    // `only`, when set, is the fields the hop speaks for: the stretch also holds
    // someone else's change to the others.
    type Hop = { to: number; sent: Record<string, unknown>; only?: string[] }
    const moved = new Map<string, Map<number, Hop>>()

    // Temporary id -> real id, for every create this run has had answered. A
    // caller names a row by the id it last saw, and the write it asks for may
    // run after the answer was stored but before the caller heard of the new
    // id (LAM-169): the row is then found under its real one, not lost.
    const swapped = new Map<string, string>()
    const live = (id: string) => swapped.get(id) ?? id
    function unalias<T extends object>(patch: T): T {
        const filed = patch as Filed & InFolder
        if (
            !filed.epic_id &&
            !filed.milestone_id &&
            !filed.label_ids &&
            !filed.sprint_ids &&
            !filed.folder_id &&
            !filed.parent_id
        ) {
            return patch
        }
        const out = { ...filed }
        if (out.epic_id) out.epic_id = live(out.epic_id)
        if (out.milestone_id) out.milestone_id = live(out.milestone_id)
        if (out.label_ids) out.label_ids = out.label_ids.map(live)
        if (out.sprint_ids) out.sprint_ids = out.sprint_ids.map(live)
        if (out.folder_id) out.folder_id = live(out.folder_id)
        if (out.parent_id) out.parent_id = live(out.parent_id)
        return out as T
    }

    // The version a new edit is made on top of. `began` is the version the user
    // saw when they started typing; `now` is what the row is at this moment, which
    // a live update from someone else may have moved on. The edit keeps `began`
    // (so the server refuses it if the row changed since) unless that version is
    // only behind because of this client's own saved writes, or unknown.
    // `keys` are the fields the edit changes: a hop that speaks only for some
    // fields is followed only by an edit to those.
    function editBase(
        id: string,
        began: number | null,
        now: number | null,
        keys: string[],
    ): { base: number | null; sent?: Record<string, unknown> } {
        if (began === null || began < 1 || now === null) return { base: now }
        let version = began
        let sent: Record<string, unknown> | undefined
        const path = moved.get(id)
        for (let hops = 0; path?.has(version) && hops < 1000; hops++) {
            const hop = path.get(version)!
            if (hop.only && keys.some((key) => !hop.only!.includes(key))) break
            version = hop.to
            sent = hop.sent
        }
        return { base: Math.min(version, now), sent }
    }

    // What an edit queued ahead sends for the fields it changes itself. Only for
    // an entity whose refusals are merged field by field (`clash`), the one
    // place `was` decides whose a field is.
    function ownFields(entry: OutboxEntry): Record<string, unknown> | undefined {
        if (entry.kind !== 'update' || !entry.was || !rulesFor(entry.entity).clash) return undefined
        const payload = entry.payload as Record<string, unknown>
        return Object.fromEntries(Object.keys(entry.was).map((key) => [key, payload[key]]))
    }

    // Whether an entry is, or may be, on the wire: this tab's in-memory mark, or
    // the one kept in the entry for every tab sharing the database (LFW-123). One
    // left by a tab that closed before its answer came still counts: that request
    // may have been applied.
    const onTheWire = (entry: OutboxEntry) => entry.id === inFlight || entry.sending_at !== undefined

    // Whether a new edit may be folded into `entry` instead of queued behind
    // it. Only when the server certainly has not applied that entry: it was
    // never sent, or the server refused it. An entry that was sent and got no
    // answer may have been applied - if its payload were replaced now, the
    // retry would be refused as a conflict with our own lost write and there
    // would be no telling the two apart. One another tab is sending would be
    // deleted with this edit in it when that tab's answer is stored.
    function canFold(entry: OutboxEntry): boolean {
        if (onTheWire(entry)) return false
        if (entry.kind === 'archive' || entry.kind === 'unarchive') return false
        return entry.attempts === 0 || entry.state !== 'pending'
    }

    async function create<N extends EntityName>(entity: N, input: EntityCreates[N]): Promise<EntityRows[N]> {
        if (!isRunning()) throw new Error('the sync engine is not running')
        const rules = rulesFor(entity)
        const id = newId(rules.tempPrefix)
        const row = await db.write(async (tx) => {
            // A ticket made under an epic, sprint, milestone or label that was
            // answered while this write waited its turn: see `update`. The read
            // resolves only after the writes ahead of this one, so `swapped` is
            // current after it.
            await tx.outbox.forEntity(id)
            const given = unalias(input as object) as typeof input
            // Through the row and back, so the entry carries what the entity
            // keeps of the input and nothing the caller happened to pass along.
            const payload = rules.copyOf(rules.fromCreate(id, given, { at: stamp(), accountId }))
            await tx.outbox.add({
                kind: 'create',
                entity,
                entity_id: id,
                payload,
                idempotency_key: newKey(),
                base_version: null,
                ...blank(),
            } as never)
            return rebuild(tx, entity, id)
        })
        notify()
        kick()
        return row!
    }

    async function update<N extends EntityName>(
        entity: N,
        id: string,
        patch: Partial<EntityFields[N]>,
        options: UpdateOptions = {},
    ): Promise<boolean> {
        if (!isRunning()) throw new Error('the sync engine is not running')
        const rules = rulesFor(entity)
        const queued = await db.write(async (tx) => {
            id = live(id)
            const { rows, server: copies } = tables(tx, entity)
            const local = await rows.get(id)
            if (!local) return null
            // An epic, sprint, milestone or label named by a temporary id may have
            // been answered while this write waited its turn. Its answer renamed the
            // id everywhere in the queue, but this entry was not in the queue yet, so
            // a temporary id queued now would never be swapped and the entry would
            // wait for ever. The read above resolves only after every write ahead of
            // this one has finished, so `swapped` is current here, not at the top.
            patch = unalias(patch)
            const before = rules.fieldsOf(local) as Record<string, unknown>
            const next = { ...before, ...patch }
            // Each patched field as it was when this edit began: what the autosave
            // saw on the first keystroke, else (and after our own acked write,
            // whose value it then is) what we know.
            const wasOf = (sent?: Record<string, unknown>) =>
                Object.fromEntries(
                    Object.keys(patch).map((key) => {
                        const given = options.was && key in options.was ? options.was[key] : undefined
                        const acked = sent && key in sent ? sent[key] : undefined
                        // A field made of parts (a document's body) says for itself which part began where.
                        if (rules.startOf) {
                            return [key, rules.startOf(key, (patch as Record<string, unknown>)[key], given, acked, before[key])]
                        }
                        return [key, acked !== undefined ? acked : options.was && key in options.was ? given : before[key]]
                    }),
                )
            if (rules.sameFields(rules.fieldsOf(local), next)) return 'unchanged'

            const entries = await tx.outbox.forEntity(id)
            const last = entries.at(-1)
            // A row whose archive is parked is kept so it can be reached, not
            // so it can be edited: the user decides about the archive first.
            if (last?.kind === 'archive') return 'held'
            if (last && canFold(last)) {
                // A refused entry is worth sending again once its payload has
                // changed; a conflict still needs someone to decide.
                const state = last.state === 'failed' ? 'pending' : last.state
                await tx.outbox.put({
                    ...last,
                    payload: { ...last.payload, ...patch },
                    // The earliest value of each field stays.
                    was: last.was ? (rules.foldWas ? rules.foldWas(last.was, wasOf()) : { ...wasOf(), ...last.was }) : undefined,
                    state,
                    attempts: state === last.state ? last.attempts : 0,
                    error: state === last.state ? last.error : null,
                    created_at: stamp(),
                } as OutboxEntry)
            } else {
                const server = await copies.get(id)
                const from = editBase(id, options.base ?? null, server?.version ?? null, Object.keys(patch))
                await tx.outbox.add({
                    kind: 'update',
                    entity,
                    entity_id: id,
                    payload: next,
                    // Behind another entry there is no version to name yet:
                    // that entry's answer fills it in (`adopt`).
                    base_version: last ? null : from.base,
                    // Behind the user's own edit, the fields that edit changes start
                    // from what it sends, not from what the field showed when the
                    // typing began: a refusal of this one must not count the user's
                    // own earlier save as someone else's (LFW-116).
                    was: wasOf(last ? ownFields(last) : from.sent),
                    ...blank(),
                } as never)
            }
            await rebuild(tx, entity, id)
            return 'queued'
        })
        if (queued === 'queued') {
            notify()
            kick()
        }
        return queued !== null && queued !== 'held'
    }

    async function archive<N extends EntityName>(entity: N, id: string, ...rest: ArchiveArgs<N>): Promise<boolean> {
        if (!isRunning()) throw new Error('the sync engine is not running')
        const found = await db.write(async (tx) => {
            id = live(id)
            const { rows, server: copies } = tables(tx, entity)
            const held = await rows.get(id)
            if (!held) return false
            const entries = await tx.outbox.forEntity(id)
            if (entries.at(-1)?.kind === 'archive') return false
            lastSeen.set(id, held)
            // What a deleted folder held moves up into its parent now, as the server will
            // make it: the tree on screen is right before the delete is even sent.
            if (entity === 'document_folder') await refileFolder(tx, id, (held as InFolder).parent_id ?? null)
            const only = entries.length === 1 ? entries[0] : undefined
            if (only && only.kind === 'create' && only.attempts === 0 && !onTheWire(only)) {
                // The server has never heard of this one, so there is
                // nothing to archive there: the create is simply withdrawn.
                await tx.outbox.delete(only.id)
                if (entity in RELEASES) await release(tx, entity as keyof typeof RELEASES, id)
            } else {
                const server = await copies.get(id)
                await tx.outbox.add({
                    kind: 'archive',
                    entity,
                    entity_id: id,
                    payload: rest[0] ?? null,
                    base_version: entries.length > 0 ? null : (server?.version ?? null),
                    ...blank(),
                } as never)
            }
            await rebuild(tx, entity, id)
            return true
        })
        if (found) {
            notify()
            kick()
        }
        return found
    }

    async function unarchive<N extends EntityName>(entity: N, snapshot: EntityRows[N]): Promise<string | null> {
        if (!isRunning()) throw new Error('the sync engine is not running')
        const rules = rulesFor(entity)
        const id = snapshot.id
        const result = await db.write(async (tx) => {
            const { rows, server: copies } = tables(tx, entity)
            const entries = await tx.outbox.forEntity(id)
            const last = entries.at(-1)
            if (last?.kind === 'archive' && !onTheWire(last) && (last.attempts === 0 || last.state !== 'pending')) {
                // The server has not applied it (never sent, or refused):
                // withdrawing it is the whole undo.
                waits.delete(last.id)
                await tx.outbox.delete(last.id)
                await rebuild(tx, entity, id)
                return id
            }
            const visible = await rows.get(id)
            if (last?.kind !== 'archive' && visible) return null // not archived
            // With the archive on the wire the server's copy is still here.
            const row = ((await copies.get(id)) ?? lastSeen.get(id) ?? snapshot) as EntityRows[N]
            if (!visible && entries.length === 0 && isTempId(id)) {
                // Archiving withdrew the create, so it exists nowhere:
                // make it again, as the user had it.
                const fresh = newId(rules.tempPrefix)
                await tx.outbox.add({
                    kind: 'create',
                    entity,
                    entity_id: fresh,
                    payload: rules.copyOf(row),
                    idempotency_key: newKey(),
                    base_version: null,
                    ...blank(),
                } as never)
                await rebuild(tx, entity, fresh)
                return fresh
            }
            await tx.outbox.add({
                kind: 'unarchive',
                entity,
                entity_id: id,
                payload: { ...row },
                // Behind another entry the answer to that one fills it in. Alone,
                // it is at the version its archive made.
                base_version: last ? null : (buried.get(id) ?? row.version + 1),
                ...blank(),
            } as never)
            await rebuild(tx, entity, id)
            return id
        })
        if (result !== null) {
            notify()
            kick()
        }
        return result
    }

    // ── answers from the server ─────────────────────────────────────────────

    // The server has this row at `server` because of `entry`. Entries queued
    // behind it were made on top of it, so they now name its version - and its
    // id, when the entry was the create and the id until now was temporary.
    async function adopt(tx: SyncTx, entry: OutboxEntry, server: { id: string; version: number }): Promise<SyncChange> {
        const from = entry.entity_id
        const { rows, server: copies } = tables(tx, entry.entity)
        await tx.outbox.delete(entry.id)
        if (entry.kind === 'update' && entry.base_version !== null && server.version > entry.base_version) {
            const path = moved.get(server.id) ?? new Map<number, Hop>()
            path.set(entry.base_version, { to: server.version, sent: entry.payload as Record<string, unknown> })
            // An edit merged on top of someone else's change also moved the row
            // from the version it was first sent on, but only for the fields it
            // changed: the rest of that stretch is theirs (LFW-116).
            if (entry.began !== undefined && entry.was && !path.has(entry.began)) {
                path.set(entry.began, { to: server.version, sent: entry.payload as Record<string, unknown>, only: Object.keys(entry.was) })
            }
            moved.set(server.id, path)
        }
        for (const later of await tx.outbox.forEntity(from)) {
            await tx.outbox.put({ ...later, entity_id: server.id, base_version: server.version })
        }
        if (from !== server.id) {
            swapped.set(from, server.id)
            await rows.delete(from)
        }
        await copies.put(server)
        if (entry.entity in RELEASES && from !== server.id) await renameFiled(tx, entry.entity as keyof typeof RELEASES, from, server.id)
        if (entry.entity === 'document_folder' && from !== server.id) await refileFolder(tx, from, server.id)
        await rebuild(tx, entry.entity, server.id)
        return from === server.id ? {} : { swap: { from, to: server.id } }
    }

    // The server has archived this row, at `version` when that is known.
    // Normally nothing is queued behind an archive and the row is simply
    // forgotten. An unarchive queued behind it (an undo made while the archive
    // was on the wire) is kept, and now names the archived version. `current` is
    // the archived row, when the server sent it.
    async function archived(tx: SyncTx, entry: OutboxEntry, version: number | null, current?: EntityRows[EntityName]) {
        const { carry } = rulesFor(entry.entity)
        const copy = await tables(tx, entry.entity).server.get(entry.entity_id)
        const row = current && copy && carry ? carry(current, copy) : (current ?? copy)
        if (row) lastSeen.set(entry.entity_id, row)
        const behind = (await tx.outbox.forEntity(entry.entity_id)).filter((queued) => queued.id !== entry.id)
        if (behind.length === 0) {
            await forget(tx, entry.entity, entry.entity_id)
            return
        }
        waits.delete(entry.id)
        await tx.outbox.delete(entry.id)
        await tables(tx, entry.entity).server.delete(entry.entity_id)
        const next = { ...behind[0], base_version: version } as OutboxEntry
        if (row && next.kind === 'unarchive') next.payload = { ...row } as typeof next.payload
        await tx.outbox.put(next)
        await rebuild(tx, entry.entity, entry.entity_id)
    }

    async function forget(tx: SyncTx, entity: EntityName, id: string) {
        moved.delete(id)
        for (const entry of await tx.outbox.forEntity(id)) {
            waits.delete(entry.id)
            await tx.outbox.delete(entry.id)
        }
        const { rows, server } = tables(tx, entity)
        await server.delete(id)
        await rows.delete(id)
    }

    // A 409 that is really a success: the server is already where this entry
    // wanted it. An archive of something that is archived, whoever did it; or an
    // update refused because of a change that is ours and identical to what we
    // sent - the first attempt landed and only its response was lost. "Ours"
    // alone is not enough: the same user editing in another tab is a real
    // conflict, and adopting it would silently drop this edit.
    function alreadyApplied(entry: OutboxEntry, conflict: EntityConflicts[EntityName]): boolean {
        const rules = rulesFor(entry.entity)
        if (entry.kind === 'archive') return rules.conflictIsArchive(conflict)
        // Only an edit, or a restore whose response was lost (it is back, by
        // us, as sent), can have been applied and answered with a conflict.
        if (entry.kind !== 'update' && entry.kind !== 'unarchive') return false
        const sent = entry.kind === 'update' ? entry.payload : rules.fieldsOf(entry.payload)
        return (
            !rules.conflictIsArchive(conflict) &&
            rules.conflictIsBy(conflict, accountId) &&
            rules.sameFields(rules.fieldsOf(conflict.current), sent)
        )
    }

    // The create this client sent landed, and someone archived the row before
    // the retry came: the server answers a replay of its key with the archived
    // conflict and the row. The create is therefore done, with a real id and a
    // history, and what is left is the user's own edits made since (if any).
    // Nothing here is an error for the user to puzzle over.
    async function createdThenArchived(
        tx: SyncTx,
        entry: OutboxEntry,
        conflict: EntityConflicts[EntityName],
    ): Promise<SyncChange> {
        const from = entry.entity_id
        const to = conflict.current.id
        waits.delete(entry.id)
        // A late frame for the row's life before the archive must not bring
        // it back.
        buried.set(to, Math.max(conflict.current.version, buried.get(to) ?? 0))

        const behind = (await tx.outbox.forEntity(from)).filter((queued) => queued.id !== entry.id)
        // Edits are worth keeping. An archive queued behind is the user saying
        // what the other person did, so there is nothing left to decide.
        if (behind.length === 0 || behind.some((queued) => queued.kind === 'archive')) {
            await forget(tx, entry.entity, from)
            // The feed may have shown it under its real id already.
            await forget(tx, entry.entity, to)
            return {}
        }

        // The edits become the same conflict an edit to an archived row is:
        // the head of the queue, parked, on the real id. The panel it gets
        // offers "Keep mine as a new one", which makes a create of its own,
        // under a key of its own.
        const { rows, server } = tables(tx, entry.entity)
        await tx.outbox.delete(entry.id)
        for (const [index, queued] of behind.entries()) {
            const moved = { ...queued, entity_id: to, base_version: index === 0 ? conflict.current.version : null }
            await tx.outbox.put(
                (index === 0 ? { ...moved, state: 'conflict', conflict, error: null } : moved) as OutboxEntry,
            )
        }
        swapped.set(from, to)
        await rows.delete(from)
        await server.put(conflict.current)
        await rebuild(tx, entry.entity, to)
        return { swap: { from, to } }
    }

    async function settle(sent: OutboxEntry, outcome: AnyOutcome): Promise<SyncChange> {
        if (outcome.type === 'network') {
            // With the browser saying it is offline, a failed request says
            // nothing about the server and `online` retries at once: a backoff
            // here would only make that wait longer.
            if (connectivity.isOnline()) {
                networkFailures += 1
                networkRetryAt = timer.now() + delay(networkFailures)
            }
        } else {
            networkFailures = 0
            networkRetryAt = 0
        }

        return db.write(async (tx) => {
            // The entry cannot have changed while it was on the wire (nothing
            // folds into, retries or discards the in-flight entry), but it is
            // read again so that what is written back is what is stored. Its
            // answer is here: it is no longer on the wire (LFW-123).
            const stored = await tx.outbox.get(sent.id)
            if (!stored) return {}
            const { sending_at: sendingAt, ...rest } = stored
            const entry = rest as OutboxEntry
            if (sendingAt !== undefined) await tx.outbox.put(entry)
            const rules = rulesFor(entry.entity)

            const park = async (change: Partial<OutboxEntry>) => {
                const parked = { ...entry, ...change } as OutboxEntry
                await tx.outbox.put(parked)
                // Whether an archive queued here hides the row depends on the
                // state of what is ahead of it.
                await rebuild(tx, parked.entity, parked.entity_id)
                return {}
            }
            const unanswered = (error: EntryError) =>
                park({ attempts: entry.attempts + 1, error })

            switch (outcome.type) {
                case 'ok':
                    waits.delete(entry.id)
                    if (outcome.row) return adopt(tx, entry, outcome.row)
                    // Our own archive. Its echo says so; a late echo of an
                    // earlier write must not bring the row back before it.
                    if (entry.base_version !== null) buried.set(entry.entity_id, entry.base_version + 1)
                    buriedBy.delete(entry.entity_id)
                    // The id leaves the tickets that had it, as the feed's
                    // `<name>.deleted` would make it.
                    if (entry.entity in RELEASES) await release(tx, entry.entity as keyof typeof RELEASES, entry.entity_id)
                    if (entry.entity === 'document_folder') await refileFolder(tx, entry.entity_id, await folderParent(tx, entry.entity_id))
                    await archived(tx, entry, entry.base_version === null ? null : entry.base_version + 1)
                    return {}

                case 'network':
                    return unanswered({ status: 0, code: 'network', errors: [] })

                case 'conflict':
                    if (entry.kind === 'create' && rules.conflictIsArchive(outcome.conflict)) {
                        return createdThenArchived(tx, entry, outcome.conflict)
                    }
                    if (alreadyApplied(entry, outcome.conflict)) {
                        if (entry.kind === 'archive') {
                            const { current } = outcome.conflict
                            buried.set(entry.entity_id, Math.max(current.version, buried.get(entry.entity_id) ?? 0))
                            buriedBy.delete(entry.entity_id)
                            await archived(tx, entry, current.version, current)
                            return {}
                        }
                        return adopt(tx, entry, outcome.conflict.current)
                    }
                    // Someone else's change to other fields than the ones this edit
                    // changed is no conflict: the edit goes again on top of it,
                    // on their version, and nothing is shown. Only a field both
                    // changed needs a person (and only that field is shown).
                    // Only for a refusal a newer version explains: one at the very
                    // version that was sent would be refused again for ever.
                    if (
                        entry.kind === 'update' &&
                        entry.was &&
                        rules.clash &&
                        rules.merge &&
                        !rules.conflictIsArchive(outcome.conflict) &&
                        (sent.base_version === null || outcome.conflict.current.version > sent.base_version)
                    ) {
                        const { current } = outcome.conflict
                        const clashing = rules.clash(current, entry.was)
                        const payload = rules.merge(entry.payload, current, entry.was)
                        const { server: copies } = tables(tx, entry.entity)
                        const known = await copies.get(entry.entity_id)
                        await copies.put(rules.carry && known ? rules.carry(current, known) : current)
                        if (clashing.length > 0) {
                            return park({ state: 'conflict', conflict: outcome.conflict, error: null, payload, clashing } as Partial<OutboxEntry>)
                        }
                        // `was` is kept (as of their copy, which the edit now starts
                        // from), so a second refusal (another write by them, or this
                        // same answer reaching another tab that sent the entry too)
                        // is merged again rather than parked whole against the
                        // user's own words (LFW-120).
                        const was = rules.rebaseWas ? rules.rebaseWas(entry.was, current) : entry.was
                        const { clashing: _clashing, ...rest } = entry
                        await tx.outbox.put({
                            ...rest,
                            was,
                            began: entry.began ?? entry.base_version ?? undefined,
                            payload,
                            base_version: current.version,
                            state: 'pending',
                            attempts: 0,
                            error: null,
                            conflict: null,
                        } as OutboxEntry)
                        await rebuild(tx, entry.entity, entry.entity_id)
                        return {}
                    }
                    // The freshest copy of a live row is worth keeping: it
                    // is what a discard goes back to.
                    // Not for a restore: its 409 can equally describe a row
                    // that is live again or one archived once more, and a
                    // discard must leave an archived row archived.
                    if (!rules.conflictIsArchive(outcome.conflict) && entry.kind !== 'unarchive') {
                        await tables(tx, entry.entity).server.put(outcome.conflict.current)
                    }
                    return park({ state: 'conflict', conflict: outcome.conflict, error: null } as Partial<OutboxEntry>)

                case 'http':
                    switch (classify(outcome.error)) {
                        case 'unauthorized':
                            paused = true
                            return park({ state: 'unauthorized', error: outcome.error })
                        case 'server':
                        case 'network':
                            waits.set(entry.id, timer.now() + delay(entry.attempts + 1))
                            return unanswered(outcome.error)
                        default:
                            // Validation, forbidden, not found, a 409 that is not
                            // a conflict: the server understood and said
                            // no. Sending the same thing again would get the
                            // same no.
                            return park({ state: 'failed', error: outcome.error })
                    }
            }
        })
    }

    // ── hydration ───────────────────────────────────────────────────────────

    async function applyServerState(tx: SyncTx, server: ServerState, heldBefore: Set<string>) {
        await tx.teams.clear()
        await tx.projects.clear()
        for (const team of server.teams) await tx.teams.put(team)
        for (const project of server.projects) await tx.projects.put(project)

        // A row with anything in the outbox is the user's until that is
        // resolved: its row on screen is left exactly as it is.
        const dirty = new Set((await tx.outbox.all()).map((entry) => entry.entity_id))
        for (const entity of Object.keys(server.rows) as EntityName[]) {
            await applyList(tx, entity, server.rows[entity], dirty, heldBefore)
        }
    }

    // Every id this database held (either copy) when a list was asked for. Another tab
    // of the same database can store a row the server made after the list was read
    // (LFW-122): missing from the list, that row is new, not deleted.
    function heldIds(entities: readonly EntityName[]): Promise<Set<string>> {
        return db.ids(entities)
    }

    // The server's complete list of one entity. `heldBefore`: what the database held
    // when the list was asked for (heldIds).
    async function applyList(
        tx: SyncTx,
        entity: EntityName,
        list: { id: string; version: number }[],
        dirty: Set<string>,
        heldBefore: Set<string>,
    ) {
        const { rows, server: copies } = tables(tx, entity)
        const listed = new Set<string>()
        const { owned, unversioned, relist } = rulesFor(entity)
        for (const row of list) {
            listed.add(row.id)
            if (landed.has(row.id)) {
                const held = await copies.get(row.id)
                // Nothing newer than what our own write was answered with.
                if (held && (unversioned || row.version <= held.version)) {
                    if (relist) {
                        const next = relist(row, held, landed.get(row.id))
                        await copies.put(next)
                        if (!dirty.has(row.id)) await rows.put(next)
                    }
                    continue
                }
                if (!held && row.version <= (buried.get(row.id) ?? 0)) continue
            }
            await copies.put(row)
            if (!dirty.has(row.id)) await rows.put(row)
            else if (owned) await keepOwned(rows, row, owned)
        }

        // Gone from a complete list means archived somewhere else. With
        // unsent changes it stays, and sending them is what reports the
        // archive (409). A row stored after the list was asked for (by another
        // tab) is newer than the list, not gone from it (LFW-122).
        const known = [...(await copies.all()), ...(await rows.all())]
        for (const row of known) {
            if (listed.has(row.id) || dirty.has(row.id) || landed.has(row.id) || !heldBefore.has(row.id)) continue
            await copies.delete(row.id)
            await rows.delete(row.id)
            // Its `<name>.deleted` was missed (this device was offline): the tickets,
            // and what is queued for them, let go of it here instead (LFW-97).
            if (entity in RELEASES) await release(tx, entity as keyof typeof RELEASES, row.id)
        }
    }

    // The rows our own sends reached while the lists of this hydration were on the
    // wire, by real id, each with the server's copy from before the first of them.
    const landed = new Map<string, EntityRows[EntityName] | undefined>()

    // Wakes `sendUntil` when there may be something new to send.
    let poke = () => {}

    // Sends what may go before the lists are applied, until they are all in.
    async function sendUntil(listing: Promise<unknown>) {
        let listed = false
        const over = () => {
            listed = true
        }
        const done = listing.then(over, over)
        while (!listed && isRunning()) {
            const poked = new Promise<void>((resolve) => (poke = resolve))
            if (await sendNext(true)) continue
            scheduleWake()
            await Promise.race([done, poked])
        }
    }

    async function runHydration() {
        hydrateWanted = false
        landed.clear()
        hydration = 'running'
        notify()

        let applied = false
        try {
            const renamesBefore = renameCount
            const heldBefore = await heldIds(ENTITIES.map((entity) => entity.name))
            const listing = Promise.race([remote.listEverything(), halted])
            await sendUntil(listing)
            const server = await listing
            if (!server || !isRunning()) return
            // A team or project renamed while this list was on the wire would come back
            // under its old name: there is no version to tell the two apart (LAM-149).
            for (const [which, { name, key, seq }] of renamed) {
                if (seq <= renamesBefore) continue
                const [kind, id] = which.split(':')
                if (kind === 'team') {
                    const row = server.teams.find((r) => r.id === id)
                    if (row) row.name = name
                    continue
                }
                const row = server.projects.find((r) => r.id === id)
                if (row) {
                    row.name = name
                    if (key !== undefined) row.key = key
                }
            }
            await db.write((tx) => applyServerState(tx, server, heldBefore))
            applied = true
        } catch (error) {
            if (!(error instanceof ListFailure)) throw error
            if (error.kind === 'unauthorized') paused = true
            else hydrationFailure = error.kind === 'network' ? 'network' : 'server'
        } finally {
            if (applied) {
                hydrated = true
                hydrationFailure = null
                hydrateFailures = 0
            } else {
                hydrateFailures += 1
                hydrateRetryAt = timer.now() + delay(hydrateFailures)
            }
            landed.clear()
            hydration = applied ? 'done' : 'failed'
            const waiters = hydrateWaiters
            hydrateWaiters = []
            for (const resolve of waiters) resolve(applied)
            if (isRunning()) notify()
        }
    }

    // The part of a hydration that is about saved views, run by the same worker
    // for the same reason (ONE WORKER above). Nothing is written, and no
    // listener told, when the list is what this device already holds. Like a
    // hydration it sends while its list is on the wire (LFW-124): every 15 s, a
    // change must not wait for a list per team.
    async function runSavedViews() {
        savedViewsWanted = false
        if (paused || !connectivity.isOnline()) return
        landed.clear()
        try {
            const heldBefore = await heldIds(['saved_view'])
            const listing = Promise.race([savedViewEntity.remote.list(deps.api), halted])
            await sendUntil(listing)
            const list = await listing
            if (!list || !isRunning()) return
            const changed = await db.write(async (tx) => {
                const held = new Map((await tx.entity('saved_view').server.all()).map((view) => [view.id, view]))
                const same = (view: SavedView) => {
                    const copy = held.get(view.id)
                    return copy !== undefined && copy.updated_at === view.updated_at && savedViewEntity.rules.sameFields(copy, view)
                }
                if (held.size === list.length && list.every(same)) return false
                const dirty = new Set((await tx.outbox.all()).map((entry) => entry.entity_id))
                await applyList(tx, 'saved_view', list, dirty, heldBefore)
                return true
            })
            if (changed && isRunning()) notify()
        } catch (error) {
            if (!(error instanceof ListFailure)) throw error
            if (error.kind !== 'unauthorized') return
            paused = true
            notify()
        } finally {
            landed.clear()
        }
    }

    function refreshSavedViews() {
        if (!isRunning()) return
        savedViewsWanted = true
        kick()
    }

    function hydrate(): Promise<boolean> {
        if (!isRunning()) return Promise.resolve(false)
        hydrateWanted = true
        const done = new Promise<boolean>((resolve) => hydrateWaiters.push(resolve))
        kick()
        return done
    }

    // ── the change feed ─────────────────────────────────────────────────────

    // The server's copy is what a frame is compared with and what it replaces.
    // A row with entries in the outbox is the user's until those are
    // resolved - the same rule hydration follows - so only its server copy
    // moves: the row on screen stays as it is, and a later discard goes back to
    // the newest state rather than the one we last heard. Its entries are not
    // touched either: a base version that is now stale must still reach the
    // server and come back as the 409 that LAM-71 shows.
    // `epic.deleted`, `milestone.deleted`, `label.deleted` and `sprint.deleted`
    // do not rewrite the tickets that pointed at the resource (no
    // `ticket.updated`, no version change): the database nulls the reference or
    // drops the id, and a client does the same to the tickets it holds
    // (docs/realtime.md). Both copies of every ticket are cleared, and so is
    // anything still queued for them - a send that named the gone id would be a
    // 422 for something the user never chose - and the version stays where it is.
    async function release(tx: SyncTx, resource: keyof typeof RELEASES, gone: string) {
        await rewriteFiled(tx, RELEASES[resource], gone)
    }

    // A label, epic, sprint or milestone made here is named by a temporary id
    // until the server answers; the tickets that were given it, and what is
    // queued for them, name it too. Swapping it for the real id keeps it on them.
    async function renameFiled(tx: SyncTx, resource: keyof typeof RELEASES, from: string, to: string) {
        const swap = (id: string) => (id === from ? to : id)
        await rewriteFiled(
            tx,
            (ticket) => {
                switch (resource) {
                    case 'epic':
                        return ticket.epic_id === from ? { ...ticket, epic_id: to } : ticket
                    case 'milestone':
                        return ticket.milestone_id === from ? { ...ticket, milestone_id: to } : ticket
                    case 'label':
                        return ticket.label_ids?.includes(from) ? { ...ticket, label_ids: ticket.label_ids.map(swap) } : ticket
                    case 'sprint':
                        return ticket.sprint_ids?.includes(from) ? { ...ticket, sprint_ids: ticket.sprint_ids.map(swap) } : ticket
                }
            },
            from,
        )
    }

    // Every document and folder that names folder `from` - both copies, and what is
    // queued for them - names `to` instead: the folder's parent when it is deleted
    // (null is the project's top level), its real id when its create is answered. No
    // version moves: for a delete the server's own announcements follow, and for an
    // id swap nothing changed on the server at all.
    async function refileFolder(tx: SyncTx, from: string, to: string | null) {
        for (const [entity, key] of FOLDER_REFS) {
            const { rows, server: copies } = tables(tx, entity)
            for (const table of [copies, rows]) {
                for (const row of (await table.all()) as Record<string, unknown>[]) {
                    if (row[key] === from) await table.put({ ...row, [key]: to })
                }
            }
            for (const entry of await tx.outbox.all()) {
                if (entry.entity !== entity || entry.kind === 'archive') continue
                const payload = entry.payload as Record<string, unknown>
                if (payload[key] === from) await tx.outbox.put({ ...entry, payload: { ...payload, [key]: to } } as OutboxEntry)
            }
        }
    }

    async function folderParent(tx: SyncTx, id: string): Promise<string | null> {
        const { rows, server: copies } = tables(tx, 'document_folder')
        const held = (await copies.get(id)) ?? (await rows.get(id))
        return held?.parent_id ?? null
    }

    async function rewriteFiled(tx: SyncTx, clear: Release, gone: string) {
        for (const table of [tx.serverTickets, tx.tickets]) {
            for (const ticket of await table.all()) {
                const cleared = clear(ticket, gone)
                if (cleared !== ticket) await table.put(cleared)
            }
        }
        for (const entry of await tx.outbox.all()) {
            if (entry.entity !== 'ticket') continue
            if (entry.kind === 'update' || entry.kind === 'create') {
                const cleared = clear(entry.payload as never, gone)
                if (cleared === entry.payload) continue
                // A refused entry is worth sending again once its payload has changed,
                // as in `update`: the id that just left may be what it was refused for.
                const again = entry.state === 'failed' ? { state: 'pending', attempts: 0, error: null } : {}
                await tx.outbox.put({ ...entry, ...again, payload: cleared } as OutboxEntry)
            } else if (entry.kind === 'unarchive') {
                const cleared = clear(entry.payload, gone)
                if (cleared !== entry.payload) await tx.outbox.put({ ...entry, payload: cleared } as OutboxEntry)
            }
        }
    }

    async function applyOne(tx: SyncTx, { entity, type, row }: AnyEvent): Promise<boolean> {
        const id = row.id
        const { rows, server: copies } = tables(tx, entity)
        const server = await copies.get(id)
        const dirty = (await tx.outbox.forEntity(id)).length > 0

        if (type === 'archived') {
            if (server && row.version < server.version) return false
            buried.set(id, Math.max(row.version, buried.get(id) ?? 0))
            if (rulesFor(entity).revives) buriedBy.set(id, row)
            // Whether or not this device held the resource, it may hold tickets
            // that name it.
            if (entity in RELEASES) await release(tx, entity as keyof typeof RELEASES, id)
            if (entity === 'document_folder') await refileFolder(tx, id, (row as InFolder).parent_id ?? null)
            if (!server && !(await rows.get(id))) return entity in RELEASES || entity === 'document_folder'
            await copies.delete(id)
            // With unsent changes the row stays, and sending them is what
            // reports the archive (409).
            if (!dirty) await rows.delete(id)
            return true
        }

        // An unversioned entity's frames are all at version 1: there is nothing
        // to compare with the server's copy, so a frame is an upsert. The buried
        // check still holds - a deleted id is never used again - but for the one
        // frame an entity says brings back what a frame buried (a saved view made private, LFW-128).
        const rules = rulesFor(entity)
        if (server && !rules.unversioned && row.version <= server.version) return false
        if (row.version <= (buried.get(id) ?? 0)) {
            const by = buriedBy.get(id)
            if (by === undefined || !rules.revives?.(row, by, accountId)) return false
        }
        buried.delete(id)
        buriedBy.delete(id)
        const held = rules.carry ? (server ?? (await rows.get(id))) : undefined
        const next = held ? rules.carry!(row, held) : row
        await copies.put(next)
        if (!dirty) await rows.put(next)
        else if (rules.owned) await keepOwned(rows, next, rules.owned)
        return true
    }

    // A row with unsent changes still takes what only the server writes (a ticket's
    // number) from its new server copy; the user's own changes on it stay.
    async function keepOwned(rows: Rows['rows'], server: { id: string }, owned: (row: any, server: any) => any) {
        const mine = await rows.get(server.id)
        if (mine) await rows.put(owned(mine, server))
    }

    async function applyQueuedEvents() {
        while (remoteQueue.length > 0 && isRunning()) {
            const batch = remoteQueue
            remoteQueue = []
            let changed = false
            for (const item of batch) {
                let applied = false
                try {
                    const event = item.event
                    applied = await db.write((tx) =>
                        'projectGone' in event
                            ? dropProject(tx, event)
                            : 'sprintMoved' in event
                              ? moveSprint(tx, event)
                              : applyOne(tx, event),
                    )
                } catch (error) {
                    // One bad write must not stop the rest; the next hydration
                    // repairs whatever it would have done.
                    console.error('could not apply a remote change', error)
                }
                changed ||= applied
                item.resolve(applied)
            }
            if (changed && isRunning()) notify()
        }
    }

    // `project.deleted` (LFS-86): the server deleted the project's tickets (with their comments),
    // epics, sprints, milestones, boards, document folders and saved views with it, and announces
    // none of them one by one (docs/realtime.md). They go from both copies here, and so does
    // everything queued for them: a send about a row that no longer exists could only fail, or
    // retry for ever. Its documents stay, moved to the project's team and out of any folder - the
    // server's `document.updated` frames for them come first, so this only covers a frame that
    // was missed, and what is queued for one is moved with it.
    // The frame's team is used when the project row is already gone (a list that ran while it was
    // deleted can drop the project and still hold some of its rows).
    async function dropProject(tx: SyncTx, { projectGone: id, teamId }: ProjectGone): Promise<boolean> {
        const project = await tx.projects.get(id)
        const team = project?.team_id ?? teamId

        const gone = new Set<string>()
        const drop = async (entity: EntityName, goes: (row: Record<string, unknown>) => boolean) => {
            const { rows, server: copies } = tables(tx, entity)
            for (const table of [copies, rows]) {
                for (const row of (await table.all()) as Record<string, unknown>[]) {
                    if (!goes(row)) continue
                    gone.add(row.id as string)
                    await table.delete(row.id as string)
                }
            }
        }
        const inProject = (row: Record<string, unknown>) => row.project_id === id
        for (const entity of ['ticket', 'epic', 'sprint', 'milestone', 'board', 'document_folder'] as const) {
            await drop(entity, inProject)
        }
        const lost = new Set(gone)
        await drop('comment', (row) => lost.has(row.ticket_id as string))
        // A view of the project, or of one of its boards.
        await drop('saved_view', (row) => inProject(row) || lost.has(row.board_id as string))

        const moved = (row: Record<string, unknown>) =>
            team && (row.project_id === id || lost.has(row.folder_id as string))
                ? { ...row, team_id: team, project_id: null, folder_id: null }
                : row
        let changed = project !== undefined || gone.size > 0
        const { rows: docs, server: docCopies } = tables(tx, 'document')
        for (const table of [docCopies, docs]) {
            for (const row of (await table.all()) as Record<string, unknown>[]) {
                const next = moved(row)
                if (next === row) continue
                await table.put(next)
                changed = true
            }
        }

        for (const entry of await tx.outbox.all()) {
            const payload = (entry.payload ?? {}) as Record<string, unknown>
            const about =
                gone.has(entry.entity_id) ||
                (entry.entity !== 'document' && inProject(payload)) ||
                lost.has(payload.ticket_id as string) ||
                lost.has(payload.board_id as string)
            if (about) {
                changed = true
                waits.delete(entry.id)
                await tx.outbox.delete(entry.id)
                continue
            }
            if (entry.entity === 'document' && entry.kind !== 'archive') {
                const next = moved(payload)
                if (next === payload) continue
                // An edit carries only the project and folder; a create and an unarchive carry the
                // team as well.
                if (entry.kind === 'update') delete next.team_id
                await tx.outbox.put({ ...entry, payload: next } as OutboxEntry)
                changed = true
            }
        }
        if (project) await tx.projects.delete(id)
        return changed
    }

    function projectGone(frame: unknown): ProjectGone | null {
        if (typeof frame !== 'object' || frame === null) return null
        const { type, project_id: id, team_id: teamId } = frame as { type?: unknown; project_id?: unknown; team_id?: unknown }
        if (type !== 'project.deleted' || typeof id !== 'string') return null
        return { projectGone: id, teamId: typeof teamId === 'string' ? teamId : null }
    }

    // A ticket's sprints are not on its `ticket.updated`, but the `activity.created` that
    // follows it names the sprint it joined or left (LFW-75). The server's copy takes the
    // change, and so does what is queued for the ticket: an edit carries every sprint the
    // ticket had when it was made, and sending that old list would undo this one. A queued
    // edit that itself puts the ticket in this sprint, or takes it out, stays the user's.
    async function moveSprint(tx: SyncTx, { sprintMoved: sprint, ticketId, joined }: SprintMove): Promise<boolean> {
        const server = await tx.serverTickets.get(ticketId)
        if (!server || (server.sprint_ids ?? []).includes(sprint) === joined) return false
        const moved = (ids: string[] = []) => {
            const others = ids.filter((id) => id !== sprint)
            return joined ? [...others, sprint] : others
        }
        await tx.serverTickets.put({ ...server, sprint_ids: moved(server.sprint_ids) })
        for (const entry of await tx.outbox.forEntity(ticketId)) {
            if (entry.entity !== 'ticket' || entry.kind !== 'update' || !entry.payload.sprint_ids) continue
            const was = entry.was?.sprint_ids as string[] | undefined
            if (was && was.includes(sprint) !== entry.payload.sprint_ids.includes(sprint)) continue
            await tx.outbox.put({
                ...entry,
                payload: { ...entry.payload, sprint_ids: moved(entry.payload.sprint_ids) },
                ...(was ? { was: { ...entry.was, sprint_ids: moved(was) } } : {}),
            })
        }
        await rebuild(tx, 'ticket', ticketId)
        return true
    }

    function sprintMove(frame: unknown): SprintMove | null {
        if (typeof frame !== 'object' || frame === null) return null
        const { type, activity } = frame as { type?: unknown; activity?: unknown }
        if (type !== 'activity.created' || typeof activity !== 'object' || activity === null) return null
        const { kind, entity_id: ticketId, summary_before, summary_after } = activity as Record<string, unknown>
        if (kind !== 'sprint_added' && kind !== 'sprint_removed') return null
        const joined = kind === 'sprint_added'
        const sprint = joined ? summary_after : summary_before
        if (typeof ticketId !== 'string' || typeof sprint !== 'string') return null
        return { sprintMoved: sprint, ticketId, joined }
    }

    // Teams and projects are read-only context, not sync entities: there is no outbox, no
    // version, and a rename is a direct call. The event carries a project with no board,
    // so only the name is read from either frame, and a project's key (the letters of its
    // ticket ids): a ticket's id is put together from it when shown, so every id follows.
    // `key` undefined leaves the key as it is.
    let renameCount = 0
    const renamed = new Map<string, { name: string; key?: string | null; seq: number }>()

    async function setContextName(kind: 'team' | 'project', id: string, name: string, key?: string | null): Promise<boolean> {
        if (!isRunning()) return false
        const keyed = kind === 'project' && key !== undefined
        renamed.set(`${kind}:${id}`, { name, ...(keyed ? { key } : {}), seq: ++renameCount })
        const changed = await db.write(async (tx) => {
            if (kind === 'team') {
                const row = await tx.teams.get(id)
                if (!row || row.name === name) return false
                await tx.teams.put({ ...row, name })
                return true
            }
            const row = await tx.projects.get(id)
            if (!row || (row.name === name && (!keyed || (row.key ?? null) === key))) return false
            await tx.projects.put({ ...row, name, ...(keyed ? { key } : {}) })
            return true
        })
        if (changed && isRunning()) notify()
        return changed
    }

    // A team or project this client has not heard of arrives whole (LAM-199): created by someone
    // else, or by the MCP tools. A team brings its seeded statuses with it, since no status.*
    // frame is sent for them. The frame is enough to show the row at once. Never a
    // hydration: that re-lists the whole workspace, which a busy workspace answers slowly, and it
    // would run once per frame. A new project's board (the frame carries only its id and
    // columns) is the one thing fetched, and only that board.
    async function addContext(kind: 'team' | 'project', body: Record<string, unknown>): Promise<boolean> {
        if (!isRunning()) return false
        const id = body.id as string
        const name = body.name as string
        const added = await db.write(async (tx) => {
            if (kind === 'team') {
                if (await tx.teams.get(id)) return false
                if (typeof body.workspace_id !== 'string') return false
                const role = body.my_role
                await tx.teams.put({
                    id,
                    workspace_id: body.workspace_id,
                    name,
                    my_role: role === 'owner' || role === 'admin' || role === 'member' ? role : null,
                })
                const statuses = Array.isArray(body.statuses) ? (body.statuses as Record<string, unknown>[]) : []
                for (const st of statuses) {
                    if (typeof st.id !== 'string' || typeof st.name !== 'string') continue
                    const row = {
                        id: st.id,
                        team_id: id,
                        name: st.name,
                        color: typeof st.color === 'string' ? st.color : '',
                        position: typeof st.position === 'number' ? st.position : 0,
                        category: typeof st.category === 'string' ? st.category : 'not_started',
                        version: 1,
                    }
                    await tx.statuses.put(row)
                    await tx.serverStatuses.put(row)
                }
                return true
            }
            if (await tx.projects.get(id)) return false
            if (typeof body.team_id !== 'string') return false
            await tx.projects.put({ id, team_id: body.team_id, name, key: typeof body.key === 'string' ? body.key : null })
            return true
        })
        if (added && isRunning()) {
            notify()
            if (kind === 'project' && typeof body.board_id === 'string') void fetchBoard(id, body.board_id)
        }
        return added
    }

    // The board seeded with a project made elsewhere, read and applied as a board.updated would
    // be (so a board this client already holds, or has edits queued for, is handled as that
    // frame is). A failure is left for the next hydration to repair.
    async function fetchBoard(projectId: string | null, boardId: string): Promise<boolean> {
        try {
            const { data } = await deps.api.GET('/api/v1/boards/{id}', { params: { path: { id: boardId } } })
            if (!data || !isRunning()) return false
            await applyRemote({
                type: 'board.updated',
                actor_id: '',
                at: new Date().toISOString(),
                project_id: projectId ?? data.project_id,
                board_id: boardId,
                board: data,
            })
            return true
        } catch {
            // Offline or refused: nothing is lost, a hydration brings the board.
            return false
        }
    }

    // team.updated / project.updated: a known id takes the name only (a rename's project carries
    // no board and its team no statuses, so nothing else may be read from it); an unknown id is a
    // create and is inserted.
    function contextFrame(frame: unknown): Promise<boolean> | null {
        if (typeof frame !== 'object' || frame === null) return null
        const { type, team, project } = frame as { type?: unknown; team?: unknown; project?: unknown }
        const kind = type === 'team.updated' ? 'team' : type === 'project.updated' ? 'project' : null
        if (!kind) return null
        const body = (kind === 'team' ? team : project) as Record<string, unknown> | undefined
        if (typeof body?.id !== 'string' || typeof body.name !== 'string') return Promise.resolve(false)
        const { id, name } = body as { id: string; name: string }
        const key = kind === 'project' && (typeof body.key === 'string' || body.key === null) ? (body.key as string | null) : undefined
        return setContextName(kind, id, name, key).then(async (renamedRow) => {
            if (renamedRow) return true
            return addContext(kind, body)
        })
    }

    // team.joined (ADR 0009): this account joined a team, here or on another device. Every list
    // held was made before it could see that team, so everything is listed again.
    const isTeamJoined = (frame: unknown) =>
        typeof frame === 'object' && frame !== null && (frame as { type?: unknown }).type === 'team.joined'

    function applyRemote(frame: unknown): Promise<boolean> {
        if (isTeamJoined(frame)) return isRunning() ? hydrate() : Promise.resolve(false)
        const rename = contextFrame(frame)
        if (rename) return rename
        const event: AnyEvent | ProjectGone | SprintMove | null = projectGone(frame) ?? sprintMove(frame) ?? remote.parseEvent(frame)
        if (!event || !isRunning()) return Promise.resolve(false)
        const done = new Promise<boolean>((resolve) => remoteQueue.push({ event, resolve }))
        kick()
        return done
    }

    // ── the worker ──────────────────────────────────────────────────────────

    // The oldest entry that may be sent now: at the head of its entity's queue
    // (FIFO per entity - a parked head blocks that one and no other),
    // pending, and not waiting out a backoff. Marked in flight inside the same
    // transaction that chose it, so a concurrent edit either lands before it is
    // chosen or sees that it is on the wire.
    // `listing`: the lists of a hydration are on the wire (see ONE WORKER).
    function pickNext(listing: boolean): Promise<OutboxEntry | null> {
        return db.write(async (tx) => {
            const now = timer.now()
            decidedAt = now
            const headSeen = new Set<string>()
            for (const head of await tx.outbox.all()) {
                if (headSeen.has(head.entity_id)) continue
                headSeen.add(head.entity_id)
                if (head.state !== 'pending') continue
                if (listing && (head.kind === 'archive' || head.kind === 'unarchive')) continue
                if ((waits.get(head.id) ?? 0) > now) continue
                // A ticket that names a label, epic, sprint or milestone the
                // server has not heard of yet waits for that create, which was
                // queued before it.
                // A document filed in a folder made here, or a folder made inside one, waits
                // for that folder's create the same way.
                if (waitsForFolder(head)) continue
                if (head.entity === 'ticket' && head.kind !== 'archive' && head.kind !== 'unarchive') {
                    const { payload } = head
                    if (
                        payload.label_ids?.some(isTempId) ||
                        payload.sprint_ids?.some(isTempId) ||
                        (payload.epic_id && isTempId(payload.epic_id)) ||
                        (payload.milestone_id && isTempId(payload.milestone_id))
                    ) {
                        continue
                    }
                }

                let entry = head
                if (entry.kind !== 'create' && entry.base_version === null) {
                    // Only possible if the entry it was queued behind vanished
                    // without answering. The server's copy is the best base.
                    const server = await tables(tx, entry.entity).server.get(entry.entity_id)
                    if (server) entry = { ...entry, base_version: server.version }
                }
                // Kept in the entry, so the other tabs see it is on the wire (LFW-123).
                entry = { ...entry, sending_at: stamp() }
                await tx.outbox.put(entry)
                inFlight = entry.id
                return entry
            }
            return null
        })
    }

    // The clock reading the worker last decided by (canSend, pickNext). A
    // deadline that is later than this reading was not yet due when the worker
    // decided to stop, so it must still get a wake-up even if the clock has
    // since passed it (see scheduleWake).
    let decidedAt = Number.NEGATIVE_INFINITY

    // Another hydration asked for during one does not hold the sends: they go
    // out during that one as well.
    const canSend = (listing: boolean) => {
        decidedAt = timer.now()
        return isRunning() && !paused && (listing || !hydrateWanted) && connectivity.isOnline() && decidedAt >= networkRetryAt
    }

    // A new engine means a session that works: whatever an earlier run parked
    // for a 401 (the tab was closed, or reloaded, before the user signed in)
    // is theirs to send now.
    let unparkWanted = true

    // What a send may read besides its entry (see SendContext).
    const sendContext = (entity: EntityName) => ({
        server: (id: string) => db.write((tx) => tables(tx, entity).server.get(id)),
        rows: () => db.write((tx) => tables(tx, entity).rows.all()),
    })

    // Another tab is sending: the worker goes on without, and is woken when that
    // tab is done, to send whatever it left.
    let awaitingLock = false
    function sendWhenFreed(lock: SendLock) {
        if (awaitingLock) return
        awaitingLock = true
        const freed = () => {
            awaitingLock = false
            kick()
        }
        lock.freed().then(freed, freed)
    }

    // Sends the next entry that may go and stores its answer. False when there is
    // none, another tab is sending, or the engine stopped.
    async function sendNext(listing: boolean): Promise<boolean> {
        if (!canSend(listing)) return false
        const letGo = deps.sendLock && (await deps.sendLock.take())
        if (deps.sendLock && !letGo) {
            sendWhenFreed(deps.sendLock)
            return false
        }
        try {
            const entry = await pickNext(listing)
            if (!entry) return false
            const context = sendContext(entry.entity)
            const before = listing ? await context.server(entry.entity_id) : undefined
            const outcome = await Promise.race([remote.send(entry, context), halted])
            // Stopped while it was on the wire: the answer is not recorded.
            // The entry stays pending, exactly as if the response was lost.
            if (!outcome || !isRunning()) return false
            const change = await settle(entry, outcome)
            const row = outcome.type === 'ok' ? outcome.row : outcome.type === 'conflict' ? outcome.conflict.current : null
            if (listing && row && !landed.has(row.id)) landed.set(row.id, before)
            inFlight = null
            notify(change)
            return true
        } finally {
            // Also on the early returns and on a throw.
            inFlight = null
            letGo?.()
        }
    }

    async function pass() {
        if (unparkWanted) {
            unparkWanted = false
            await unparkUnauthorized()
        }
        // Attempted even when the browser says it is offline: the failure is
        // what tells the screen "could not load" instead of "still loading".
        if (hydrateWanted) await runHydration()
        if (savedViewsWanted && isRunning()) await runSavedViews()
        // Also when nothing can be sent: the feed is not blocked by a pause or
        // by being offline, only by a request actually on the wire.
        await applyQueuedEvents()

        while (await sendNext(false)) await applyQueuedEvents()
        scheduleWake()
    }

    // One pass at a time. A kick during a pass asks for one more afterwards, so
    // nothing queued while it was busy is left waiting for the next event.
    function kick() {
        if (!isRunning()) return
        if (working) {
            again = true
            poke()
            return
        }
        working = (async () => {
            try {
                do {
                    again = false
                    await pass()
                } while (again && isRunning())
            } catch (error) {
                console.error('the sync engine hit an unexpected error', error)
            } finally {
                working = null
            }
        })()
    }

    function scheduleWake() {
        if (wake !== null) timer.clear(wake)
        wake = null
        if (!isRunning() || paused) return

        // Deadlines are compared with the reading the worker decided by, not
        // with the clock now: one that fell due between that decision and this
        // line would otherwise be dropped, and nothing would ever try again.
        // It is fired at once (delay 0). A deadline that was already due when
        // the worker decided is not here: the worker sent, or has a reason not
        // to, so this cannot spin.
        const now = timer.now()
        const since = Math.min(decidedAt, now)
        const times = [...waits.values(), networkRetryAt]
        if (hydration === 'failed') times.push(hydrateRetryAt)
        const next = Math.min(...times.filter((time) => time > since))
        if (!Number.isFinite(next)) return

        wake = timer.set(() => {
            wake = null
            if (hydration === 'failed' && timer.now() >= hydrateRetryAt) hydrateWanted = true
            kick()
        }, Math.max(0, next - now))
    }

    async function idle() {
        while (working) await working
    }

    // ── resolving parked entries ────────────────────────────────────────────

    // Another tab has it on the wire (LFW-123): the server may apply it whatever this
    // tab does, so it is not discarded, retried or resolved from here until its answer
    // is stored. A parked entry never carries the mark (settle clears it).
    const sentElsewhere = (entry: OutboxEntry) => entry.state === 'pending' && entry.sending_at !== undefined

    async function retry(entryId: number): Promise<boolean> {
        if (!isRunning() || entryId === inFlight) return false
        const found = await db.write(async (tx) => {
            const entry = await tx.outbox.get(entryId)
            if (!entry || entryId === inFlight || sentElsewhere(entry)) return false
            await tx.outbox.put({
                ...entry,
                // "Mine wins" is still conditional: it names the version the
                // conflict showed, so a third writer in the gap is caught too.
                base_version: entry.conflict ? entry.conflict.current.version : entry.base_version,
                was: undefined,
                clashing: undefined,
                state: 'pending',
                attempts: 0,
                error: null,
                conflict: null,
            })
            // A retried archive hides its row again while it is on the wire.
            await rebuild(tx, entry.entity, entry.entity_id)
            return true
        })
        if (found) {
            waits.delete(entryId)
            notify()
            kick()
        }
        return found
    }

    // Drops `entry` and everything queued behind it, and puts the row back to
    // the server's copy. Shared by discard and keepAsNew, which differ only in
    // what they do first.
    async function dropFrom(tx: SyncTx, entry: OutboxEntry) {
        for (const queued of await tx.outbox.forEntity(entry.entity_id)) {
            if (queued.id < entry.id) continue
            waits.delete(queued.id)
            await tx.outbox.delete(queued.id)
        }
        // The server's copy of an archived row is not something to go
        // back to: it is gone, and the row goes with it.
        if (entry.conflict && rulesFor(entry.entity).conflictIsArchive(entry.conflict)) {
            await tables(tx, entry.entity).server.delete(entry.entity_id)
        }
        await rebuild(tx, entry.entity, entry.entity_id)
        // A create that will never be sent: nothing can keep its temporary id.
        if (entry.kind === 'create' && entry.entity in RELEASES) {
            await release(tx, entry.entity as keyof typeof RELEASES, entry.entity_id)
        }
        if (entry.kind === 'create' && entry.entity === 'document_folder') {
            await refileFolder(tx, entry.entity_id, (entry.payload as InFolder).parent_id ?? null)
        }
    }

    async function discard(entryId: number): Promise<boolean> {
        if (!isRunning() || entryId === inFlight) return false
        const found = await db.write(async (tx) => {
            const entry = await tx.outbox.get(entryId)
            if (!entry || entryId === inFlight || sentElsewhere(entry)) return false
            await dropFrom(tx, entry)
            return true
        })
        if (found) {
            notify()
            kick()
        }
        return found
    }

    async function keepTheirs(entryId: number): Promise<{ found: boolean; kept: boolean }> {
        if (!isRunning() || entryId === inFlight) return { found: false, kept: false }
        const result = await db.write(async (tx) => {
            const entry = await tx.outbox.get(entryId)
            if (!entry || entryId === inFlight || sentElsewhere(entry)) return { found: false, kept: false }
            const rules = rulesFor(entry.entity)
            const partial =
                entry.kind === 'update' &&
                entry.state === 'conflict' &&
                entry.conflict &&
                !rules.conflictIsArchive(entry.conflict) &&
                entry.clashing &&
                rules.yieldTo
            if (!partial) {
                await dropFrom(tx, entry)
                return { found: true, kept: false }
            }
            const { current } = entry.conflict!
            const clashing = entry.clashing!
            const known = await tables(tx, entry.entity).server.get(entry.entity_id)
            const theirs = rules.fieldsOf(rules.carry && known ? rules.carry(current, known) : current)
            const payload = rules.yieldTo!(entry.payload, current, clashing)
            if (rules.sameFields(theirs, payload)) {
                await dropFrom(tx, entry)
                return { found: true, kept: false }
            }
            // The edits queued behind it were made before the collision was shown
            // (the page is read-only while it is undecided): their copy of the
            // collided fields is the same version being set aside.
            for (const queued of await tx.outbox.forEntity(entry.entity_id)) {
                if (queued.id <= entry.id || queued.kind !== 'update') continue
                await tx.outbox.put({ ...queued, payload: rules.yieldTo!(queued.payload, current, clashing) } as OutboxEntry)
            }
            const was = entry.was ? Object.fromEntries(Object.entries(entry.was).filter(([key]) => !clashing.includes(key))) : undefined
            await tx.outbox.put({
                ...entry,
                payload,
                base_version: current.version,
                was,
                clashing: undefined,
                state: 'pending',
                attempts: 0,
                error: null,
                conflict: null,
            } as OutboxEntry)
            await rebuild(tx, entry.entity, entry.entity_id)
            return { found: true, kept: true }
        })
        if (result.found) {
            waits.delete(entryId)
            notify()
            kick()
        }
        return result
    }

    async function keepAsNew(entryId: number): Promise<string | null> {
        if (!isRunning() || entryId === inFlight) return null
        const created = await db.write(async (tx) => {
            const entry = await tx.outbox.get(entryId)
            if (!entry || entryId === inFlight || sentElsewhere(entry)) return null
            if ((entry.kind !== 'update' && entry.kind !== 'unarchive') || entry.state !== 'conflict') return null
            // The row is the user's version: the server's copy with every
            // entry of theirs replayed on top, the ones behind the conflict
            // included. It has to be read before `dropFrom` rewrites it.
            const mine = await tables(tx, entry.entity).rows.get(entry.entity_id)
            if (!mine) return null

            const rules = rulesFor(entry.entity)
            const id = newId(rules.tempPrefix)
            await tx.outbox.add({
                kind: 'create',
                entity: entry.entity,
                entity_id: id,
                // The title as the user left it: a copy is not marked as one.
                payload: rules.copyOf(mine),
                // A new one is a new request: it must not replay the one
                // this was a conflict with.
                idempotency_key: newKey(),
                base_version: null,
                ...blank(),
            } as never)
            await rebuild(tx, entry.entity, id)
            await dropFrom(tx, entry)
            return id
        })
        if (created) {
            notify()
            kick()
        }
        return created
    }

    function unparkUnauthorized() {
        return db.write(async (tx) => {
            for (const entry of await tx.outbox.all()) {
                if (entry.state !== 'unauthorized') continue
                await tx.outbox.put({ ...entry, state: 'pending', error: null })
            }
        })
    }

    async function resume() {
        if (!isRunning()) return
        paused = false
        await unparkUnauthorized()
        if (hydration === 'failed') hydrateWanted = true
        notify()
        kick()
    }

    // Forgets every backoff. The same thing coming back online does, for the
    // person who knows better than the browser that the network is back.
    function retryNow() {
        if (!isRunning()) return
        networkRetryAt = 0
        waits.clear()
        if (hydration === 'failed') hydrateWanted = true
        kick()
    }

    // ── lifecycle ───────────────────────────────────────────────────────────

    function start() {
        if (phase !== 'new') throw new Error('a sync engine starts once; make a new one')
        phase = 'running'
        // Back online is the best moment to try everything again, whatever
        // each entry was waiting for.
        offOnline = connectivity.onOnline(retryNow)
        hydrateWanted = true
        kick()
    }

    async function stop() {
        if (phase === 'stopped') return
        phase = 'stopped'
        offOnline()
        if (wake !== null) timer.clear(wake)
        wake = null
        halt()
        await idle()
        // Anyone still waiting on a hydration that will now never run.
        for (const resolve of hydrateWaiters) resolve(false)
        hydrateWaiters = []
        for (const item of remoteQueue) item.resolve(false)
        remoteQueue = []
    }

    return {
        start,
        stop,
        idle,
        hydrate,
        refreshSavedViews,
        status: () => ({ hydration, hydrated, paused, hydrationFailure }),
        create,
        update,
        archive,
        unarchive,
        createTicket: (ticket) => create('ticket', ticket),
        updateTicket: (id, patch, options) => update('ticket', id, patch, options),
        archiveTicket: (id) => archive('ticket', id),
        archivedTicket: (id) => (lastSeen.get(live(id)) as Ticket | undefined) ?? null,
        unarchiveTicket: (ticket) => unarchive('ticket', ticket),
        createLabel: (label) => create('label', label),
        updateLabel: (id, patch) => update('label', id, patch),
        deleteLabel: (id) => archive('label', id),
        createEpic: (epic) => create('epic', epic),
        updateEpic: (id, patch) => update('epic', id, patch),
        deleteEpic: (id) => archive('epic', id),
        createSprint: (sprint) => create('sprint', sprint),
        updateSprint: (id, patch) => update('sprint', id, patch),
        deleteSprint: (id) => archive('sprint', id),
        createMilestone: (milestone) => create('milestone', milestone),
        updateMilestone: (id, patch) => update('milestone', id, patch),
        deleteMilestone: (id) => archive('milestone', id),
        createStatus: (status) => create('status', status),
        updateStatus: (id, patch) => update('status', id, patch),
        deleteStatus: (id, moveTo) => archive('status', id, { move_to: moveTo }),
        refreshBoard: (id) => (isRunning() ? fetchBoard(null, id) : Promise.resolve(false)),
        updateBoard: (id, patch) => update('board', id, patch),
        createDocument: (document) => create('document', document),
        updateDocument: (id, patch, options) => update('document', id, patch, options),
        archiveDocument: (id) => archive('document', id),
        archivedDocument: (id) => (lastSeen.get(live(id)) as Doc | undefined) ?? null,
        unarchiveDocument: (document) => unarchive('document', document),
        retry,
        discard,
        keepTheirs,
        keepAsNew,
        resume,
        retryNow,
        applyRemote,
        setContextName,
        subscribe(listener) {
            listeners.add(listener)
            return () => {
                listeners.delete(listener)
            }
        },
    }
}
