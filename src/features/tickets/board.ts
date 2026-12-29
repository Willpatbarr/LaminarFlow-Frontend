import type { Board, BoardColumn, Status, Ticket } from '@/sync'

/*
┌─ tickets ───────────────────────────────────────
│  the board's arithmetic: which cards a column shows, and where a dropped card lands
├─ out ───────────────────────────────────────────
│      POSITION_STEP, byPosition
│      cardsOf(column, tickets)             a column's cards in order
│      statusFor(column, ticket)            the status a card takes in a column
│      placeIn(column, others, status, at)  the nearest slot to `at` a card of that status may take
│      dropIndex(boxes, y)                  the slot a pointer at `y` is over: top half before a card, bottom half after
│      positionAt(others, index)            the position for a card dropped at `index`
│      moveColumn · setVisible · renameColumn · withStatusIn   a board's columns, edited
│      columnsAfterStatusRename             the columns once a status has a new name
│      columnOfStatus, lookStatus, inOrder
├─ example ───────────────────────────────────────
│      positionAt([{position: 1024}, {position: 2048}], 1)  →  1536
*/
// No Solid in here: every decision the board makes is a function of plain rows,
// so it can be read and tested without a screen.

/** The gap the server leaves between neighbours (`positionStep` in its move.go). */
export const POSITION_STEP = 1024

/** Order within a column: by position, and the id breaks a tie, as the server does. */
export function byPosition(a: Pick<Ticket, 'position' | 'id'>, b: Pick<Ticket, 'position' | 'id'>) {
    return a.position - b.position || a.id.localeCompare(b.id)
}

/** The tickets a column shows: those of its statuses, grouped by status in the column's
 *  own order, and by position within a status. Given the board's
 *  `columns`, a status mapped into two columns shows its tickets in the first of them
 *  only (board order), so a card never renders twice even if the data has such a
 *  mapping (the server no longer writes one, LAM-134). */
export function cardsOf(column: BoardColumn, tickets: Ticket[], columns: BoardColumn[] = [column]): Ticket[] {
    const earlier = new Set<string>()
    for (const other of inOrder(columns)) {
        if (other.id === column.id) break
        for (const id of other.status_ids) earlier.add(id)
    }
    return tickets
        .filter((ticket) => ticket.status_id !== null && column.status_ids.includes(ticket.status_id) && !earlier.has(ticket.status_id))
        .sort((a, b) => column.status_ids.indexOf(a.status_id!) - column.status_ids.indexOf(b.status_id!) || byPosition(a, b))
}

/** The slot nearest `index` that a card in `statusId` may take among `others` (the column's
 *  other cards, in order): cards stay grouped by status, so it is somewhere in its own
 *  status's run. `start` and `end` are that run, for `others.slice(start, end)`. */
export function placeIn(
    column: BoardColumn,
    others: Pick<Ticket, 'status_id'>[],
    statusId: string,
    index: number,
): { index: number; start: number; end: number } {
    const rank = column.status_ids.indexOf(statusId)
    const ranks = others.map((card) => column.status_ids.indexOf(card.status_id ?? ''))
    const start = ranks.filter((other) => other < rank).length
    const end = start + ranks.filter((other) => other === rank).length
    return { index: Math.max(start, Math.min(index, end)), start, end }
}

/** The status a card has once it is in `column`: the one it already has when the
 *  column holds it (a move within a column keeps its status), otherwise the
 *  column's first. Null for a column with no statuses, which takes no cards. */
export function statusFor(column: BoardColumn, ticket: Pick<Ticket, 'status_id'>): string | null {
    if (ticket.status_id && column.status_ids.includes(ticket.status_id)) return ticket.status_id
    return column.status_ids[0] ?? null
}

/** The slot a pointer at `y` is over, among the column's other cards (the one
 *  being dragged left out), given their boxes top to bottom: the number of
 *  cards whose middle the pointer is past. The top half of a card is before it
 *  (so the first card's top half is slot 0), the bottom half after it. */
export function dropIndex(boxes: { top: number; height: number }[], y: number): number {
    return boxes.filter((box) => y > box.top + box.height / 2).length
}

/** The position for a card dropped at `index` among `others` (the column's
 *  cards of the same status without the one being moved, in order). The server's own rule: the
 *  midpoint between neighbours, a step beyond an end. When there is no whole
 *  number between two neighbours this lands on one of them, and the server
 *  renumbers the column when it gets the move. The server refuses a position
 *  below 0, so the top slot is a step above the first card only when that
 *  stays at 0 or more, and otherwise half way to 0. */
export function positionAt(others: Pick<Ticket, 'position'>[], index: number): number {
    const at = Math.max(0, Math.min(index, others.length))
    if (others.length === 0) return POSITION_STEP
    if (at === 0) {
        const first = others[0].position
        return first > POSITION_STEP ? first - POSITION_STEP : Math.max(0, Math.floor(first / 2))
    }
    if (at === others.length) return others[at - 1].position + POSITION_STEP
    const low = others[at - 1].position
    return low + Math.floor((others[at].position - low) / 2)
}

// ── a board's columns, edited ───────────────────────────────────────────────
// Each returns the new `columns` for `updateBoard`, or null when the edit would
// change nothing (so nothing is queued).

const renumbered = (columns: BoardColumn[]) => columns.map((column, index) => ({ ...column, position: index + 1 }))

/** `columns` in board order. */
export function inOrder(columns: BoardColumn[]): BoardColumn[] {
    return columns.toSorted((a, b) => a.position - b.position || a.id.localeCompare(b.id))
}

export function moveColumn(columns: BoardColumn[], id: string, by: number): BoardColumn[] | null {
    const ordered = inOrder(columns)
    const from = ordered.findIndex((column) => column.id === id)
    const to = from + by
    if (from < 0 || to < 0 || to >= ordered.length) return null
    const [moved] = ordered.splice(from, 1)
    ordered.splice(to, 0, moved)
    return renumbered(ordered)
}

export function renameColumn(columns: BoardColumn[], id: string, name: string): BoardColumn[] | null {
    const text = name.trim()
    const column = columns.find((candidate) => candidate.id === id)
    if (!column || text === '' || text === column.name) return null
    return columns.map((candidate) => (candidate.id === id ? { ...candidate, name: text } : candidate))
}

/** The columns after `status` (as it was) is renamed to `name`: the column that holds it
 *  and still has its name takes the new one; a column renamed by hand keeps its own (LFW-64). */
export function columnsAfterStatusRename(columns: BoardColumn[], status: Pick<Status, 'id' | 'name'>, name: string): BoardColumn[] | null {
    const column = columns.find((candidate) => candidate.status_ids.includes(status.id) && candidate.name === status.name)
    return column ? renameColumn(columns, column.id, name) : null
}

export function setVisible(columns: BoardColumn[], id: string, visible: boolean): BoardColumn[] | null {
    const column = columns.find((candidate) => candidate.id === id)
    if (!column || column.is_visible === visible) return null
    return columns.map((candidate) => (candidate.id === id ? { ...candidate, is_visible: visible } : candidate))
}

/** Puts a status in (`on`) or takes it out of a column. A status sits in one
 *  column of a board, so putting it in takes it out of wherever it was. */
export function withStatusIn(columns: BoardColumn[], id: string, statusId: string, on: boolean): BoardColumn[] | null {
    const target = columns.find((candidate) => candidate.id === id)
    if (!target || target.status_ids.includes(statusId) === on) return null
    return columns.map((column) => {
        if (column.id === id) {
            return { ...column, status_ids: on ? [...column.status_ids, statusId] : column.status_ids.filter((s) => s !== statusId) }
        }
        return on && column.status_ids.includes(statusId)
            ? { ...column, status_ids: column.status_ids.filter((s) => s !== statusId) }
            : column
    })
}

/** The column that holds `statusId`, if any. */
export function columnOfStatus(board: Pick<Board, 'columns'>, statusId: string): BoardColumn | undefined {
    return board.columns.find((column) => column.status_ids.includes(statusId))
}

/** The hue source for a column: its first status that the team still has. */
export function lookStatus(column: BoardColumn, statuses: Status[]): Status | undefined {
    for (const id of column.status_ids) {
        const found = statuses.find((status) => status.id === id)
        if (found) return found
    }
    return undefined
}

// ── statuses no column holds (LAM-202) ──────────────────────────────────────

/** The names of the statuses a column holds, in the column's order; a status the team no
 *  longer has is skipped. */
export function shownNames(column: BoardColumn, statuses: Status[]): string[] {
    return column.status_ids.flatMap((id) => statuses.find((status) => status.id === id)?.name ?? [])
}

/** The statuses of `tickets` that no column of `board` holds, in the team's order. */
export function unmappedStatuses(board: Pick<Board, 'columns'>, tickets: Pick<Ticket, 'status_id'>[], statuses: Status[]): Status[] {
    const used = new Set(tickets.map((ticket) => ticket.status_id))
    return statuses.filter((status) => used.has(status.id) && !columnOfStatus(board, status.id))
}

/** Where an unmapped status most likely belongs: the first column (board order) that holds a
 *  status of its category, as the server places a new status (LAM-202); otherwise the first column. */
export function suggestedColumn(board: Pick<Board, 'columns'>, status: Status, statuses: Status[]): BoardColumn | undefined {
    const ordered = inOrder(board.columns)
    return (
        ordered.find((column) =>
            column.status_ids.some((id) => statuses.find((other) => other.id === id)?.category === status.category),
        ) ?? ordered[0]
    )
}
