import { isTempId } from '@/sync/types'

import { fits, isKind, known, type Box, type Change, type Piece } from './layout'

/*
┌─ dashboard ─────────────────────────────────────
│  one edit to a dashboard, made here and sent as it is
├─ out ───────────────────────────────────────────
│      apply(change, boxes)    makes it in place; false (nothing changed) when it no longer applies
│      wire(change, real)      the change with ids made on this device swapped for the server's;
│                              throws NotSentYet while one is still waiting for its real id
│      cloneBoxes(boxes)       a copy safe to change
├─ example ───────────────────────────────────────
│      apply(add_piece to a box with a list, a progress and two counts)  →  false
*/
// The app, its other tabs and devices and an agent all change the same dashboard, so what
// goes to the server is the edit ("add this piece"), never the whole layout: sending that
// would undo whatever someone else did meanwhile. The rules here are the server's
// (`internal/dashboard/layout.go`) and the Swift app's (`DashboardChange.swift`); change
// them together.

export function cloneBoxes(boxes: readonly Box[]): Box[] {
    return boxes.map((box) => ({ ...box, pieces: box.pieces.map((piece) => ({ ...piece })) }))
}

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

function boxAt(boxes: Box[], projectId: string | undefined): number {
    return boxes.findIndex((box) => same(box.project_id, projectId))
}

function pieceAt(boxes: Box[], pieceId: string | undefined): [number, number] | null {
    for (let i = 0; i < boxes.length; i++) {
        const j = boxes[i].pieces.findIndex((piece) => same(piece.id, pieceId))
        if (j >= 0) return [i, j]
    }
    return null
}

const clamp = (at: number | undefined | null, n: number) => (at === undefined || at === null ? n : Math.min(Math.max(at, 0), n))

/** Makes the change; false, with nothing changed, when it does not apply: what it names is
 *  gone or already there, or there is no room. */
export function apply(change: Change, boxes: Box[]): boolean {
    switch (change.do) {
        case 'add_project': {
            if (!change.project_id || boxAt(boxes, change.project_id) >= 0) return false
            const box: Box = {
                project_id: change.project_id,
                hue: change.hue ?? '',
                symbol: change.symbol ?? '',
                pieces: (change.pieces ?? []).map((piece) => ({ ...piece })),
            }
            boxes.splice(clamp(change.position, boxes.length), 0, box)
            return true
        }
        case 'set_project': {
            const i = boxAt(boxes, change.project_id)
            if (i < 0) return false
            boxes[i] = { ...boxes[i], hue: change.hue || boxes[i].hue, symbol: change.symbol || boxes[i].symbol }
            return true
        }
        case 'move_project': {
            if (same(change.project_id, change.before_project_id)) return false
            const i = boxAt(boxes, change.project_id)
            if (i < 0) return false
            if (change.before_project_id && boxAt(boxes, change.before_project_id) < 0) return false
            const [box] = boxes.splice(i, 1)
            const before = change.before_project_id ? boxAt(boxes, change.before_project_id) : boxes.length
            boxes.splice(before, 0, box)
            return true
        }
        case 'remove_project': {
            const i = boxAt(boxes, change.project_id)
            if (i < 0) return false
            boxes.splice(i, 1)
            return true
        }
        case 'add_piece': {
            const piece = change.piece
            const i = boxAt(boxes, change.project_id)
            if (!piece || i < 0 || pieceAt(boxes, piece.id) || !isKind(piece.kind) || !fits(piece.kind, boxes[i].pieces)) return false
            boxes[i].pieces.splice(clamp(change.position, boxes[i].pieces.length), 0, { ...piece })
            return true
        }
        case 'set_piece': {
            const at = change.piece && pieceAt(boxes, change.piece.id)
            if (!at) return false
            boxes[at[0]].pieces[at[1]] = { ...change.piece! }
            return true
        }
        case 'move_piece': {
            const at = pieceAt(boxes, change.piece_id)
            if (!at) return false
            const pieces = boxes[at[0]].pieces
            const [piece] = pieces.splice(at[1], 1)
            pieces.splice(clamp(change.position, pieces.length), 0, piece)
            return true
        }
        case 'remove_piece': {
            const at = pieceAt(boxes, change.piece_id)
            if (!at) return false
            boxes[at[0]].pieces.splice(at[1], 1)
            return true
        }
    }
    return false
}

/** A change names something made on this device that the server has not been told about
 *  yet (a ticket made offline, pinned at once). */
export class NotSentYet extends Error {
    readonly piece: Piece
    constructor(piece: Piece) {
        super('dashboard: waiting for an id from the server')
        this.piece = piece
    }
}

/** The piece with every id it points at swapped for the server's. Only the members its kind
 *  reads are sent, as the server keeps only those. */
function wirePiece(piece: Piece, real: (id: string) => string): Piece {
    const ref = (id: string) => {
        const resolved = real(id)
        // A temporary id (`tmp_…`) is a row made here the server has not answered for yet.
        if (resolved === '' || isTempId(resolved)) throw new NotSentYet(piece)
        return resolved
    }
    const out: Piece = { id: piece.id, kind: piece.kind }
    switch (piece.kind) {
        case 'count':
        case 'list':
            if (piece.status_id) out.status_id = ref(piece.status_id)
            break
        case 'milestone':
        case 'progress':
            if (piece.milestone_id) out.milestone_id = ref(piece.milestone_id)
            break
        case 'pin':
            if (piece.pin?.type === 'link') out.pin = { type: 'link', url: piece.pin.url, ...(piece.pin.title ? { title: piece.pin.title } : {}) }
            else if (piece.pin) out.pin = { type: piece.pin.type, id: ref(piece.pin.id ?? '') }
            break
    }
    return out
}

/** The change as it is sent. `real` turns an id made here into the server's once there is
 *  one; a piece this version does not know is not sent (the server would refuse the whole
 *  change for it). */
export function wire(change: Change, real: (id: string) => string): Change {
    const out: Change = { do: change.do }
    if (change.project_id) out.project_id = real(change.project_id)
    if (change.before_project_id) out.before_project_id = real(change.before_project_id)
    if (change.hue) out.hue = change.hue
    if (change.symbol) out.symbol = change.symbol
    if (change.piece_id) out.piece_id = change.piece_id
    if (change.position !== undefined && change.position !== null) out.position = change.position
    if (change.piece) out.piece = wirePiece(change.piece, real)
    if (change.do === 'add_project') out.pieces = (change.pieces ?? []).filter(known).map((piece) => wirePiece(piece, real))
    return out
}
