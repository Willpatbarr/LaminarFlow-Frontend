import type { components } from '@/api/schema'

/*
┌─ dashboard ─────────────────────────────────────
│  what a dashboard holds: one box per project, each with a few pieces (LFW-2)
├─ out ───────────────────────────────────────────
│      Box, Piece, Pin, Change     the server's own shapes (GET /dashboard, POST /dashboard/changes)
│      PIECE_KINDS, KIND_INFO      the five pieces: words, icon, and the share of a box each takes
│      place(shapes), fits(kind, pieces)   the 2 x 4 grid a box is
│      known(piece)                whether this version can draw a piece
│      PROJECT_ICONS               the icons a box may wear, by their stored (SF Symbol) names
├─ example ───────────────────────────────────────
│      place([count, progress, pin])  →  (0,0) (0,1) (1,0)
*/
// Only choices are kept (which status, which milestone, what is pinned); what a piece
// says is read from the store every time (`facts.ts`), so nothing in a saved layout
// goes stale. The shapes are the server's, as the Swift app stores them too, so the
// two apps read each other's layouts. Anything this version does not know (a kind of
// piece, a member of a box) stays in the objects as it came: it is not drawn, and it is
// never dropped.

type Schemas = components['schemas']

/** A pin as the server stores it. `type` is open: a newer app may pin something this one cannot. */
export type Pin = Omit<Schemas['Pin'], 'type'> & { type: string }

/** A piece as the server stores it. `kind` is open for the same reason. */
export type Piece = Omit<Schemas['Piece'], 'kind' | 'pin'> & { kind: string; pin?: Pin } & Record<string, unknown>

/** One project's box. */
export type Box = Omit<Schemas['Box'], 'pieces'> & { pieces: Piece[] } & Record<string, unknown>

/** One edit, as POST /dashboard/changes takes it. */
export type Change = Omit<Schemas['Change'], 'piece' | 'pieces'> & { piece?: Piece; pieces?: Piece[] | null }

export type PieceKind = 'count' | 'list' | 'milestone' | 'progress' | 'pin'

export const PIECE_KINDS: readonly PieceKind[] = ['count', 'list', 'milestone', 'progress', 'pin']

export type PinType = 'ticket' | 'document' | 'folder' | 'epic' | 'sprint' | 'milestone' | 'view' | 'link'

export const PIN_TYPES: readonly PinType[] = ['ticket', 'document', 'folder', 'epic', 'sprint', 'milestone', 'view', 'link']

export type Shape = { columns: number; rows: number }

export type KindInfo = {
    title: string
    /** What its settings ask. */
    question: string
    shape: Shape
}

/** Each kind always takes the same share of its box, in eighths (two columns by four rows). */
export const KIND_INFO: Record<PieceKind, KindInfo> = {
    count: { title: 'Ticket count', question: 'Which status?', shape: { columns: 1, rows: 1 } },
    list: { title: 'Ticket list', question: 'Which status?', shape: { columns: 2, rows: 2 } },
    milestone: { title: 'Milestone', question: 'Which milestone?', shape: { columns: 2, rows: 1 } },
    progress: { title: 'Progress', question: 'Which milestone?', shape: { columns: 2, rows: 1 } },
    pin: { title: 'Pin an item', question: 'Pin what?', shape: { columns: 1, rows: 1 } },
}

export const isKind = (kind: string): kind is PieceKind => (PIECE_KINDS as readonly string[]).includes(kind)

export const isPinType = (type: string): type is PinType => (PIN_TYPES as readonly string[]).includes(type)

/** Whether this version can draw the piece: a kind it knows, and for a pin, a type it knows
 *  with what that type needs. One it cannot is left off the screen and kept. */
export function known(piece: Piece): boolean {
    if (!isKind(piece.kind) || typeof piece.id !== 'string') return false
    if (piece.kind !== 'pin') return true
    const pin = piece.pin
    if (!pin || !isPinType(pin.type)) return false
    return pin.type === 'link' ? typeof pin.url === 'string' && pin.url !== '' : typeof pin.id === 'string' && pin.id !== ''
}

// ── the grid ────────────────────────────────────────────────────────────────

export const COLUMNS = 2
export const ROWS = 4
export const CAPACITY = COLUMNS * ROWS

export type Slot = { column: number; row: number }

/** Where each shape goes, in order; null for one that does not fit. Filled from the top:
 *  a later piece drops into an earlier gap it fits, so a half-width piece never leaves a
 *  hole beside it while another could sit there. */
export function place(shapes: readonly Shape[]): (Slot | null)[] {
    const taken = Array.from({ length: ROWS }, () => Array<boolean>(COLUMNS).fill(false))
    return shapes.map((shape) => {
        if (shape.columns > COLUMNS || shape.rows > ROWS) return null
        for (let row = 0; row <= ROWS - shape.rows; row++) {
            for (let column = 0; column <= COLUMNS - shape.columns; column++) {
                const cells: [number, number][] = []
                for (let r = row; r < row + shape.rows; r++) for (let c = column; c < column + shape.columns; c++) cells.push([r, c])
                if (!cells.every(([r, c]) => !taken[r][c])) continue
                for (const [r, c] of cells) taken[r][c] = true
                return { column, row }
            }
        }
        return null
    })
}

/** The shapes of the pieces this version draws, in order. One it does not know takes no room
 *  (the server counts it as none too). */
export function shapesOf(pieces: readonly Piece[]): Shape[] {
    return pieces.filter(known).map((piece) => KIND_INFO[piece.kind as PieceKind].shape)
}

/** Whether a piece of this kind can join these. */
export function fits(kind: PieceKind, pieces: readonly Piece[]): boolean {
    return place([...shapesOf(pieces), KIND_INFO[kind].shape]).every((slot) => slot !== null)
}

// ── a box's look ────────────────────────────────────────────────────────────

/** The colours, in the order the picker shows them and the server accepts them. */
export const HUES = ['slate', 'blue', 'teal', 'green', 'amber', 'clay', 'rust', 'violet'] as const

/** The icons a box may wear. Stored by the Swift app's SF Symbol names, which the server
 *  checks a box against; this app draws each with its own icon (`ProjectIcon`). */
export const PROJECT_ICONS = [
    'folder.fill',
    'water.waves',
    'dumbbell.fill',
    'macwindow',
    'rectangle.split.2x1.fill',
    'camera.macro',
    'lock.fill',
    'graduationcap.fill',
    'person.2.fill',
    'gamecontroller.fill',
    'book.fill',
    'hammer.fill',
    'paintbrush.fill',
    'globe',
    'cart.fill',
    'heart.fill',
    'bolt.fill',
    'leaf.fill',
    'music.note',
    'camera.fill',
    'chart.bar.fill',
    'terminal.fill',
    'house.fill',
    'star.fill',
] as const

export const DEFAULT_ICON = PROJECT_ICONS[0]

/** A new id for a piece: the server wants a uuid, lower case. */
export function newPieceId(): string {
    return crypto.randomUUID().toLowerCase()
}

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
