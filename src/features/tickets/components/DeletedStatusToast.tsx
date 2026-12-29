import { createEffect, createSignal, Show } from 'solid-js'

import { api } from '@/api/client'
import { Toast } from '@/components/ui/Toast'
import {
    boardById,
    createStatus,
    deleteStatus,
    discard,
    isTempId,
    refreshBoard,
    resolveId,
    sync,
    updateBoard,
    type Board,
    type BoardColumn,
    type Status,
} from '@/sync'

/*
┌─ tickets ───────────────────────────────────────
│  DeletedStatusToast: a status deleted without asking, with Undo (LKIT-34)
├─ out ───────────────────────────────────────────
│      deleteStatusWithUndo   deletes, then offers "Deleted status “Review”" with Undo
│      DeletedStatusToast     the toast, mounted once with the app's others
│      madeOnServer           waits for the server's id of a status just made
│      columnsShowing · restoredColumns   the board bookkeeping (pure, for tests)
*/
// A status no open ticket uses is deleted at once (the Swift app does the same), so
// Undo is the way back, as for an archive. While the delete is still in the outbox
// (offline, or refused and parked) Undo withdraws it: the same status, under the
// same id, with its columns untouched. Once the server has applied it, Undo makes
// the status again with its name, colour, category and place, and puts it back in
// the board columns that showed it. Archived tickets the server moved stay where they
// went: this app does not hold archived tickets, so it cannot say how many there were.
// An Undo that cannot be finished says so (a toast with role alert) instead of
// stopping quietly.

type Deleted = { status: Status; movedTo: string | null; boards: Board[] }

const [deleted, setDeleted] = createSignal<Deleted | null>(null)
// The name of a status whose Undo could not be finished.
const [unfinished, setUnfinished] = createSignal<string | null>(null)

/** How long Undo waits for a delete on the wire, or for the status made again, to be answered. */
const ANSWER_WAIT_MS = 15_000
const EVERY_MS = 150

const pause = () => new Promise((resolve) => setTimeout(resolve, EVERY_MS))

/** Where a status shows: each board's columns that hold it. The server unmaps a
 *  deleted status from every column, so Undo puts it back in these. */
export function columnsShowing(statusId: string, boards: Board[]): Map<string, Set<string>> {
    const shown = new Map<string, Set<string>>()
    for (const board of boards) {
        const columns = board.columns.filter((column) => column.status_ids.includes(statusId)).map((column) => column.id)
        if (columns.length > 0) shown.set(board.id, new Set(columns))
    }
    return shown
}

/**
 * A board's columns once Undo has made the status again as `statusId`. The server put
 * the new status in a column of its own choosing (LAM-202: the first), so it is taken out everywhere, and it goes back into the
 * columns that showed the old one (`wanted`). `goneId`, the deleted status, is taken out
 * too, in case the feed that unmapped it has not arrived. A column that was not there
 * before and held only the new status is not kept: its id is in `drop`.
 */
export function restoredColumns(
    columns: BoardColumn[],
    statusId: string,
    goneId: string,
    wanted: Set<string>,
    existedBefore: Set<string>,
): { columns: BoardColumn[]; drop: string[] } {
    const drop: string[] = []
    const kept: BoardColumn[] = []
    for (const column of columns) {
        const others = column.status_ids.filter((id) => id !== statusId && id !== goneId)
        const madeForIt = column.status_ids.includes(statusId) && !existedBefore.has(column.id)
        if (madeForIt && others.length === 0) {
            drop.push(column.id)
            continue
        }
        kept.push({ ...column, status_ids: wanted.has(column.id) ? [...others, statusId] : others })
    }
    return { columns: kept, drop }
}

/** The toast's words: archived tickets that used it went to `movedTo` (open ones
 *  there were none, or the delete would have asked). */
export function deletedToast(name: string, movedTo: string | null): { title: string; detail: string } {
    return {
        title: `Deleted status “${name}”`,
        detail: movedTo ? `Archived tickets in it, if any, moved to ${movedTo}.` : 'No ticket used it.',
    }
}

const plain = (board: Board): Board => ({
    ...board,
    columns: board.columns.map((column) => ({ ...column, status_ids: [...column.status_ids] })),
})

/** Deletes a status no open ticket uses and offers Undo. Resolves false if there
 *  was no such status. */
export async function deleteStatusWithUndo(status: Status, moveTo: string | null): Promise<boolean> {
    // Only the boards of the status's team can show it, or be given it again.
    const ofTeam = new Set(sync.projects.filter((project) => project.team_id === status.team_id).map((project) => project.id))
    const boards = sync.boards.filter((board) => ofTeam.has(board.project_id)).map(plain)
    const movedTo = moveTo ? (sync.statuses.find((other) => other.id === moveTo)?.name ?? null) : null
    const was = { ...status }
    if (!(await deleteStatus(status.id, moveTo))) return false
    setDeleted({ status: was, movedTo, boards })
    return true
}

/** For tests, and for sign-out. */
export function clearDeletedStatus() {
    setDeleted(null)
    setUnfinished(null)
}

/** Takes the delete back while the server has not applied it: never sent, or refused
 *  and parked. A delete on the wire is waited for. `applied` when it is no longer in
 *  the outbox (the server did it), `unknown` when it was still on the wire after the wait. */
async function withdrawDelete(statusId: string): Promise<'withdrawn' | 'applied' | 'unknown'> {
    const started = Date.now()
    for (;;) {
        const entry = sync.outbox.find((one) => one.entity === 'status' && one.kind === 'archive' && one.entity_id === statusId)
        if (!entry) return 'applied'
        // `discard` refuses the entry on the wire; it is asked again after a moment.
        if ((entry.attempts === 0 || entry.state !== 'pending') && (await discard(entry.id))) return 'withdrawn'
        if (Date.now() - started >= ANSWER_WAIT_MS) return 'unknown'
        await pause()
    }
}

/** The status made again, by the id the server gave it; null when the server has not
 *  taken it (refused, or no answer in time). */
export async function madeOnServer(tempId: string): Promise<string | null> {
    const started = Date.now()
    for (;;) {
        const id = resolveId(tempId)
        if (!isTempId(id)) return id
        const parked = sync.outbox.some((one) => one.entity_id === tempId && one.state !== 'pending')
        if (parked || Date.now() - started >= ANSWER_WAIT_MS) return null
        await pause()
    }
}

/** Resolves false when the Undo could not be finished. */
async function restore(what: Deleted): Promise<boolean> {
    const { status, boards } = what
    const withdrawn = await withdrawDelete(status.id)
    if (withdrawn === 'withdrawn') return true
    if (withdrawn === 'unknown') return false
    const made = await createStatus({
        team_id: status.team_id,
        name: status.name,
        color: status.color,
        category: status.category,
        position: status.position,
    })
    // Made offline, it was never on a board: there is nothing to put back.
    if (isTempId(status.id)) return true
    // A board column names statuses by their real id: wait for the server's answer,
    // then read each board as the server has it now (where it put the new status),
    // rather than waiting for the change feed, which may be slow or down.
    const id = await madeOnServer(made.id)
    if (!id) return false
    const shown = columnsShowing(status.id, boards)
    // Read together, and not waited for past ANSWER_WAIT_MS: a board not read by then
    // is left as it is.
    const read = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
        Promise.all(boards.map(async (board) => (await refreshBoard(board.id)) && read.add(board.id))),
        new Promise((resolve) => (timer = setTimeout(resolve, ANSWER_WAIT_MS))),
    ])
    clearTimeout(timer)
    let complete = true
    for (const before of boards) {
        if (!read.has(before.id)) {
            if (shown.has(before.id)) complete = false
            continue
        }
        const board = boardById(before.id)
        if (!board) continue
        if (!shown.has(board.id) && !board.columns.some((column) => column.status_ids.includes(id))) continue
        // Only the columns that still exist: if every one that showed it is gone,
        // the board is left as the server placed the status.
        const wanted = new Set([...(shown.get(board.id) ?? [])].filter((columnId) => board.columns.some((column) => column.id === columnId)))
        if (shown.has(board.id) && wanted.size === 0) continue
        const { columns, drop } = restoredColumns(
            plain(board).columns,
            id,
            status.id,
            wanted,
            new Set(before.columns.map((column) => column.id)),
        )
        // The board's outbox entry cannot delete a column, so one made just for the
        // new status is deleted here; the feed brings the board without it.
        for (const column of drop) {
            await api
                .DELETE('/api/v1/boards/{id}/columns/{column_id}', { params: { path: { id: board.id, column_id: column } } })
                .catch(() => undefined)
        }
        const same =
            drop.length === 0 &&
            columns.every((column, index) => {
                const was = board.columns[index]
                return was.status_ids.length === column.status_ids.length && was.status_ids.every((one) => column.status_ids.includes(one))
            })
        if (!same) await updateBoard(board.id, { columns })
    }
    return complete
}

// "Deleted status “Review”" with Undo. One at a time, like every undo toast here, and
// no timer: it stays until it is dismissed, used or replaced.
export function DeletedStatusToast() {
    // Another account's status must never be offered after signing out.
    createEffect(
        () => sync.active,
        (active) => {
            if (!active) clearDeletedStatus()
        },
    )

    async function undo() {
        const what = deleted()
        if (!what) return
        setDeleted(null)
        setUnfinished(null)
        let done = false
        try {
            done = await restore(what)
        } catch {
            // Signed out while it waited (nothing is running any more), or a call failed.
        }
        if (!done && sync.active) setUnfinished(what.status.name)
    }

    return (
        <>
            <Show when={unfinished()}>
                {(name) => (
                    <Toast
                        role="alert"
                        title={`Could not finish undoing the delete of “${name()}”`}
                        detail="Check the team's statuses and the board columns."
                        onDismiss={() => setUnfinished(null)}
                    />
                )}
            </Show>
            <Show when={deleted()}>
            {(what) => (
                <Toast
                    hue="blue"
                    mark="check"
                    title={deletedToast(what().status.name, what().movedTo).title}
                    detail={deletedToast(what().status.name, what().movedTo).detail}
                    action="Undo"
                    onAction={() => void undo()}
                    onDismiss={() => setDeleted(null)}
                />
            )}
            </Show>
        </>
    )
}
