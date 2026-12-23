import { createEffect, createSignal, Show } from 'solid-js'

import { api } from '@/api/client'
import { Toast } from '@/components/ui/Toast'
import { settledId } from '@/features/links/settled'
import { boardById, createStatus, deleteStatus, sync, updateBoard, type Board, type BoardColumn, type Status } from '@/sync'

/*
┌─ tickets ───────────────────────────────────────
│  DeletedStatusToast: a status deleted without asking, with Undo (LKIT-34)
├─ out ───────────────────────────────────────────
│      deleteStatusWithUndo   deletes, then offers "Deleted status “Review”" with Undo
│      DeletedStatusToast     the toast, mounted once with the app's others
│      columnsShowing · restoredColumns   the board bookkeeping (pure, for tests)
*/
// A status no open ticket uses is deleted at once (the Swift app does the same), so
// Undo is the way back, as for an archive. Undo makes the status again with its
// name, colour, category and place, and puts it back in the board columns that
// showed it. Archived tickets the server moved stay where they went: this app does
// not hold archived tickets, so it cannot say how many there were.

type Deleted = { status: Status; movedTo: string | null; boards: Board[] }

const [deleted, setDeleted] = createSignal<Deleted | null>(null)

/** Waits for the server's change feed to place a status made again. */
const PLACED_WAIT_MS = 5_000
const EVERY_MS = 150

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
 * the new status in a column of its own choosing (LAM-202: the first of its category, or
 * a new column named after it), so it is taken out everywhere, and it goes back into the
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
    const boards = sync.boards.map(plain)
    const movedTo = moveTo ? (sync.statuses.find((other) => other.id === moveTo)?.name ?? null) : null
    const was = { ...status }
    if (!(await deleteStatus(status.id, moveTo))) return false
    setDeleted({ status: was, movedTo, boards })
    return true
}

/** For tests, and for sign-out. */
export function clearDeletedStatus() {
    setDeleted(null)
}

async function restore(what: Deleted) {
    const { status, boards } = what
    const made = await createStatus({
        team_id: status.team_id,
        name: status.name,
        color: status.color,
        category: status.category,
        position: status.position,
    })
    // A board column names statuses by their real id: wait for the server's answer,
    // then (briefly) for the change feed to bring the columns it put the new status in.
    const settled = await settledId(made.id)
    if (!settled.ok) return
    const id = settled.data
    const shown = columnsShowing(status.id, boards)
    const placed = () => [...shown.keys()].every((boardId) => boardById(boardId)?.columns.some((column) => column.status_ids.includes(id)))
    for (const started = Date.now(); !placed() && Date.now() - started < PLACED_WAIT_MS; ) {
        await new Promise((resolve) => setTimeout(resolve, EVERY_MS))
    }
    for (const before of boards) {
        const board = boardById(before.id)
        if (!board) continue
        if (!shown.has(board.id) && !board.columns.some((column) => column.status_ids.includes(id))) continue
        const { columns, drop } = restoredColumns(
            plain(board).columns,
            id,
            status.id,
            shown.get(board.id) ?? new Set(),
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

    function undo() {
        const what = deleted()
        if (!what) return
        setDeleted(null)
        void restore(what)
    }

    return (
        <Show when={deleted()}>
            {(what) => (
                <Toast
                    hue="blue"
                    mark="check"
                    title={deletedToast(what().status.name, what().movedTo).title}
                    detail={deletedToast(what().status.name, what().movedTo).detail}
                    action="Undo"
                    onAction={undo}
                    onDismiss={clearDeletedStatus}
                />
            )}
        </Show>
    )
}
