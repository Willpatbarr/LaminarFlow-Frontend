import { describe, expect, it } from 'vitest'

import { apply, wire, NotSentYet } from './change'
import { CAPACITY, fits, KIND_INFO, known, place, shapesOf, type Box, type Piece, type PieceKind } from './layout'

// The grid and the change rules, after the Swift app's DashboardTests ("The grid") and
// the server's layout_test.go.

const shape = (kind: PieceKind) => KIND_INFO[kind].shape
const piece = (kind: string, extra: Partial<Piece> = {}): Piece => ({ id: crypto.randomUUID(), kind, ...extra })
const box = (id: string, pieces: Piece[] = []): Box => ({ project_id: id, hue: 'teal', symbol: 'folder.fill', pieces })

describe('the grid', () => {
    it('gives every piece its share', () => {
        const cells = (kind: PieceKind) => shape(kind).columns * shape(kind).rows
        expect(cells('count')).toBe(1)
        expect(cells('pin')).toBe(1)
        expect(cells('milestone')).toBe(2)
        expect(cells('progress')).toBe(2)
        expect(cells('list')).toBe(4)
        expect(CAPACITY).toBe(8)
    })

    it('drops a later small piece into the gap beside an earlier one', () => {
        expect(place([shape('count'), shape('progress'), shape('pin')])).toEqual([
            { column: 0, row: 0 },
            { column: 0, row: 1 },
            { column: 1, row: 0 },
        ])
    })

    it('fits anything that adds up to a box, in any order', () => {
        const grow = (kinds: PieceKind[], used: number) => {
            expect(place(kinds.map(shape)).every((slot) => slot !== null), kinds.join(',')).toBe(true)
            for (const kind of ['count', 'progress', 'list'] as const) {
                const cells = shape(kind).columns * shape(kind).rows
                if (used + cells <= CAPACITY) grow([...kinds, kind], used + cells)
            }
        }
        grow([], 0)
    })

    it('takes no more once full', () => {
        const pieces = [piece('list'), piece('progress'), piece('count')]
        expect(fits('milestone', pieces)).toBe(false)
        expect(fits('pin', pieces)).toBe(true)
        expect(fits('count', [...pieces, piece('pin', { pin: { type: 'ticket', id: 't' } })])).toBe(false)
    })

    it('gives a piece it does not know no room, and draws it not', () => {
        const unknown = piece('weather')
        expect(known(unknown)).toBe(false)
        expect(known(piece('pin', { pin: { type: 'person', id: crypto.randomUUID() } }))).toBe(false)
        expect(known(piece('pin', { pin: { type: 'link', url: 'https://example.com' } }))).toBe(true)
        expect(known(piece('progress'))).toBe(true)
        expect(shapesOf([unknown, piece('list')])).toEqual([shape('list')])
    })
})

describe('a change', () => {
    it('adds a piece only where there is room', () => {
        const boxes = [box('p', [piece('list'), piece('progress'), piece('count')])]
        expect(apply({ do: 'add_piece', project_id: 'p', piece: piece('milestone') }, boxes)).toBe(false)
        expect(apply({ do: 'add_piece', project_id: 'p', piece: piece('pin', { pin: { type: 'ticket', id: 't' } }) }, boxes)).toBe(true)
        expect(apply({ do: 'add_piece', project_id: 'p', piece: piece('count') }, boxes)).toBe(false)
        expect(boxes[0].pieces).toHaveLength(4)
    })

    it('does nothing for what is gone or already there', () => {
        const one = piece('count')
        const boxes = [box('p', [one])]
        expect(apply({ do: 'add_project', project_id: 'p', hue: 'blue', symbol: 'globe' }, boxes)).toBe(false)
        expect(apply({ do: 'add_piece', project_id: 'p', piece: one }, boxes)).toBe(false)
        expect(apply({ do: 'remove_project', project_id: 'q' }, boxes)).toBe(false)
        expect(apply({ do: 'remove_piece', piece_id: 'nope' }, boxes)).toBe(false)
        expect(apply({ do: 'move_project', project_id: 'p', before_project_id: 'p' }, boxes)).toBe(false)
        expect(apply({ do: 'move_project', project_id: 'p', before_project_id: 'q' }, boxes)).toBe(false)
        expect(apply({ do: 'set_project', project_id: 'q', hue: 'rust' }, boxes)).toBe(false)
        expect(boxes).toEqual([box('p', [one])])
    })

    it('moves a project in front of another, or to the end', () => {
        const boxes = [box('a'), box('b'), box('c')]
        apply({ do: 'move_project', project_id: 'c', before_project_id: 'a' }, boxes)
        expect(boxes.map((one) => one.project_id)).toEqual(['c', 'a', 'b'])
        apply({ do: 'move_project', project_id: 'c' }, boxes)
        expect(boxes.map((one) => one.project_id)).toEqual(['a', 'b', 'c'])
    })

    it('puts a piece where it is asked, within bounds', () => {
        const [a, b, c] = [piece('count'), piece('count'), piece('count')]
        const boxes = [box('p', [a, b, c])]
        apply({ do: 'move_piece', piece_id: c.id, position: 0 }, boxes)
        expect(boxes[0].pieces.map((one) => one.id)).toEqual([c.id, a.id, b.id])
        apply({ do: 'move_piece', piece_id: c.id, position: 99 }, boxes)
        expect(boxes[0].pieces.map((one) => one.id)).toEqual([a.id, b.id, c.id])
    })

    it('keeps the hue or the symbol a look change leaves out, and what it does not know', () => {
        const boxes: Box[] = [{ ...box('p'), symbol: 'sparkles', later: { kept: true } }]
        apply({ do: 'set_project', project_id: 'p', hue: 'clay' }, boxes)
        expect(boxes[0]).toEqual({ project_id: 'p', hue: 'clay', symbol: 'sparkles', pieces: [], later: { kept: true } })
    })
})

describe('a change as it is sent', () => {
    const real = '00000000-0000-4000-8000-0000000000aa'
    const status = '00000000-0000-4000-8000-0000000000bb'

    it('swaps an id made here for the server’s, and only sends what its kind reads', () => {
        const one = piece('count', { status_id: 'tmp_1', milestone_id: status })
        const sent = wire({ do: 'add_piece', project_id: real, piece: one }, (id) => (id === 'tmp_1' ? status : id))
        expect(sent).toEqual({ do: 'add_piece', project_id: real, piece: { id: one.id, kind: 'count', status_id: status } })
    })

    it('waits while an id has none from the server yet', () => {
        const one = piece('pin', { pin: { type: 'ticket', id: 'tmp_2' } })
        expect(() => wire({ do: 'add_piece', project_id: real, piece: one }, (id) => id)).toThrow(NotSentYet)
    })

    it('leaves out of a restored box a piece this version does not know', () => {
        const keep = piece('progress')
        const sent = wire({ do: 'add_project', project_id: real, hue: 'teal', symbol: 'globe', pieces: [piece('weather'), keep], position: 0 }, (id) => id)
        expect(sent.pieces).toEqual([{ id: keep.id, kind: 'progress' }])
        expect(sent.position).toBe(0)
    })

    it('sends a link with its address and name', () => {
        const link = piece('pin', { pin: { type: 'link', url: 'laminarmap://open?path=/tmp', title: 'Map' } })
        expect(wire({ do: 'set_piece', piece: link }, (id) => id).piece).toEqual({
            id: link.id,
            kind: 'pin',
            pin: { type: 'link', url: 'laminarmap://open?path=/tmp', title: 'Map' },
        })
    })
})
