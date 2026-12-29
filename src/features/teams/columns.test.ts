import { describe, expect, it } from 'vitest'

import { addColumn, moveColumn, placeStatus, rebase, removeColumn, renameColumn, sameColumns, toBody, toDrafts, unplaced, type ColumnDraft } from './columns'

const drafts = (...columns: [string, string[]][]): ColumnDraft[] =>
    columns.map(([key, status_ids]) => ({ key, id: key, name: key, is_visible: true, status_ids }))
const held = (columns: ColumnDraft[] | null) => columns?.map((column) => [column.key, column.status_ids])

describe('editing columns', () => {
    const start = drafts(['a', ['s1', 's2']], ['b', ['s3']])

    it('moves a status within a column, to another, and out of all of them', () => {
        expect(held(placeStatus(start, 's2', 'a', 0))).toEqual([['a', ['s2', 's1']], ['b', ['s3']]])
        expect(held(placeStatus(start, 's1', 'b'))).toEqual([['a', ['s2']], ['b', ['s3', 's1']]])
        expect(held(placeStatus(start, 's1', 'b', 0))).toEqual([['a', ['s2']], ['b', ['s1', 's3']]])
        const out = placeStatus(start, 's1', null)
        expect(unplaced(out, [{ id: 's1' }, { id: 's2' }, { id: 's9' }]).map((s) => s.id)).toEqual(['s1', 's9'])
    })

    it('adds, removes and moves columns, and sends null for a new one\'s id', () => {
        const added = addColumn(addColumn(start, ' Later '), 'Never')
        expect(added.map((column) => column.key)).toEqual(['a', 'b', 'new:1', 'new:2'])
        expect(toBody(added)[2]).toEqual({ id: null, name: 'Later', is_visible: true, status_ids: [] })
        expect(moveColumn(start, 'b', 0).map((column) => column.key)).toEqual(['b', 'a'])
        expect(removeColumn(start, 'a').map((column) => column.key)).toEqual(['b'])
    })

    it('knows when nothing is left to save', () => {
        expect(sameColumns(start, placeStatus(placeStatus(start, 's1', 'b'), 's1', 'a', 0))).toBe(true)
        expect(sameColumns(start, placeStatus(start, 's2', 'a', 0))).toBe(false)
    })

    it('keys columns that were never saved by their place', () => {
        const body = { id: null, name: 'To Do', is_visible: true, status_ids: [] }
        expect(toDrafts([body, body]).map((column) => column.key)).toEqual(['at:0', 'at:1'])
    })
})

describe('rebase', () => {
    const base = drafts(['a', ['s1', 's2']], ['b', ['s3']])
    const mine = renameColumn(placeStatus(base, 's1', 'b'), 'a', 'Mine')

    it('takes on a status that was added, and one that was deleted', () => {
        const theirs = drafts(['a', ['s1', 's2', 'new']], ['b', []])
        expect(held(rebase(base, theirs, mine))).toEqual([['a', ['s2', 'new']], ['b', ['s1']]])
        expect(rebase(base, theirs, mine)![0].name).toBe('Mine')
    })

    it('takes on the column a new status was given', () => {
        const theirs = [...base, ...drafts(['c', ['new']])]
        expect(held(rebase(base, theirs, mine))).toEqual([['a', ['s2']], ['b', ['s3', 's1']], ['c', ['new']]])
    })

    it('leaves a new status out when I deleted the column it went to', () => {
        const theirs = drafts(['a', ['s1', 's2', 'new']], ['b', ['s3']])
        expect(held(rebase(base, theirs, removeColumn(base, 'a')))).toEqual([['b', ['s3']]])
    })

    it('is null when someone else edited the columns themselves', () => {
        expect(rebase(base, renameColumn(base, 'a', 'Theirs'), mine)).toBeNull()
        expect(rebase(base, moveColumn(base, 'b', 0), mine)).toBeNull()
        expect(rebase(base, placeStatus(base, 's2', 'a', 0), mine)).toBeNull()
        expect(rebase(base, removeColumn(base, 'b').concat(drafts(['z', []])), mine)).toBeNull()
    })
})
