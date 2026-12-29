import { describe, expect, it } from 'vitest'

import { addColumn, firstColumn, moveColumn, placeStatus, removeColumn, sameColumns, toBody, toDrafts, unplaced, type ColumnDraft } from './columns'

const drafts = (...columns: [string, string[]][]): ColumnDraft[] =>
    columns.map(([key, status_ids]) => ({ key, id: key, name: key, is_visible: true, status_ids }))
const held = (columns: ColumnDraft[]) => columns.map((column) => [column.key, column.status_ids])

describe('editing columns', () => {
    const start = drafts(['a', ['s1', 's2']], ['b', ['s3']])

    it('moves a status within a column, and to another', () => {
        expect(held(placeStatus(start, 's2', 'a', 0))).toEqual([['a', ['s2', 's1']], ['b', ['s3']]])
        expect(held(placeStatus(start, 's1', 'b'))).toEqual([['a', ['s2']], ['b', ['s3', 's1']]])
        expect(held(placeStatus(start, 's1', 'b', 0))).toEqual([['a', ['s2']], ['b', ['s1', 's3']]])
        expect(placeStatus(start, 's1', 'gone')).toBe(start) // never nowhere
        expect(unplaced(start, [{ id: 's1' }, { id: 's9' }]).map((s) => s.id)).toEqual(['s9'])
    })

    it('adds, removes and moves columns, and sends null for a new one\'s id', () => {
        const added = addColumn(addColumn(start, 'x', ' Later '), 'y', 'Never')
        expect(added.map((column) => column.key)).toEqual(['a', 'b', 'x', 'y'])
        expect(toBody(added)[2]).toEqual({ id: null, name: 'Later', is_visible: true, status_ids: [] })
        expect(moveColumn(start, 'b', 0).map((column) => column.key)).toEqual(['b', 'a'])
        expect(held(removeColumn(start, 'a', 'b'))).toEqual([['b', ['s3', 's1', 's2']]])
    })

    it('takes the first column that is not hidden, or the first', () => {
        const hidden = start.map((column) => ({ ...column, is_visible: false }))
        expect(firstColumn(start)?.key).toBe('a')
        expect(firstColumn([hidden[0], start[1]])?.key).toBe('b')
        expect(firstColumn(hidden)?.key).toBe('a')
        expect(firstColumn([])).toBeUndefined()
    })

    it('knows when nothing is left to save', () => {
        expect(sameColumns(start, placeStatus(placeStatus(start, 's1', 'b'), 's1', 'a', 0))).toBe(true)
        expect(sameColumns(start, placeStatus(start, 's2', 'a', 0))).toBe(false)
    })

    it('keys columns that were never saved by their place', () => {
        const body = { id: null, name: 'To Do', is_visible: true, status_ids: [] }
        expect(toDrafts([body, body]).map((column) => column.key)).toEqual(['at:0', 'at:1'])
        // Saved, a column stays the one it was here.
        expect(toDrafts([{ ...body, id: 'c9' }, { ...body, id: 'c8' }], new Map([['c9', 'at:0']])).map((column) => column.key)).toEqual(['at:0', 'c8'])
    })
})
