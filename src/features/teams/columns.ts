import type { components } from '@/api/schema'

/*
┌─ teams ─────────────────────────────────────────
│  a team's board columns while they are being edited: plain rows, no Solid
├─ out ───────────────────────────────────────────
│      ColumnDraft          a column with a key that holds while it has no id
│      toDrafts, toBody     from and to the API's list
│      sameColumns          is there anything to save
│      addColumn · renameColumn · showColumn · removeColumn · moveColumn
│      placeStatus          puts a status at a place in a column
│      firstColumn          where a status goes when nobody said: as the server does it
│      unplaced             the team's statuses that no column holds yet
*/

type ColumnBody = components['schemas']['TeamColumnBody']

export type ColumnDraft = {
    key: string
    id: string | null
    name: string
    is_visible: boolean
    status_ids: string[]
}

/** The key of a column that was never saved is its place. `keys` is the key a saved one
 *  already had here, by id, so that it is still the same column once it has one. */
export function toDrafts(columns: ColumnBody[], keys?: Map<string, string>): ColumnDraft[] {
    return columns.map((column, index) => ({
        key: column.id === null ? `at:${index}` : (keys?.get(column.id) ?? column.id),
        id: column.id,
        name: column.name,
        is_visible: column.is_visible,
        status_ids: [...column.status_ids],
    }))
}

export function toBody(drafts: ColumnDraft[]): ColumnBody[] {
    return drafts.map(({ id, name, is_visible, status_ids }) => ({ id, name: name.trim(), is_visible, status_ids }))
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index])

export function sameColumns(a: ColumnDraft[], b: ColumnDraft[]): boolean {
    return (
        a.length === b.length &&
        a.every((column, index) => {
            const other = b[index]
            return (
                column.key === other.key &&
                column.name === other.name &&
                column.is_visible === other.is_visible &&
                sameList(column.status_ids, other.status_ids)
            )
        })
    )
}

let made = 0

/** A key no column has had, for one about to be added. */
export const newKey = () => `new:${(made += 1)}`

/** Adds an empty column at the end. */
export function addColumn(drafts: ColumnDraft[], key: string, name: string): ColumnDraft[] {
    return [...drafts, { key, id: null, name: name.trim(), is_visible: true, status_ids: [] }]
}

const edited = (drafts: ColumnDraft[], key: string, change: Partial<ColumnDraft>) =>
    drafts.map((column) => (column.key === key ? { ...column, ...change } : column))

export const renameColumn = (drafts: ColumnDraft[], key: string, name: string) => edited(drafts, key, { name })
export const showColumn = (drafts: ColumnDraft[], key: string, is_visible: boolean) => edited(drafts, key, { is_visible })

/** Takes a column out. Its statuses go to the end of `to`. */
export function removeColumn(drafts: ColumnDraft[], key: string, to: string | null): ColumnDraft[] {
    const held = drafts.find((column) => column.key === key)?.status_ids ?? []
    return drafts
        .filter((column) => column.key !== key)
        .map((column) => (column.key === to ? { ...column, status_ids: [...column.status_ids, ...held] } : column))
}

/** The first column that is not hidden, else the first. */
export const firstColumn = (drafts: ColumnDraft[]): ColumnDraft | undefined => drafts.find((column) => column.is_visible) ?? drafts[0]

/** Puts a column at index `to` (clamped). */
export function moveColumn(drafts: ColumnDraft[], key: string, to: number): ColumnDraft[] {
    const moved = drafts.find((column) => column.key === key)
    if (!moved) return drafts
    const rest = drafts.filter((column) => column.key !== key)
    rest.splice(Math.max(0, Math.min(to, rest.length)), 0, moved)
    return rest
}

/** Takes a status out of wherever it is and puts it at `index` of a column (the end when
 *  left out). Nothing changes when there is no such column any more. */
export function placeStatus(drafts: ColumnDraft[], statusId: string, key: string, index?: number): ColumnDraft[] {
    if (!drafts.some((column) => column.key === key)) return drafts
    return drafts.map((column) => {
        const held = column.status_ids.includes(statusId)
        if (column.key !== key) return held ? { ...column, status_ids: column.status_ids.filter((id) => id !== statusId) } : column
        const status_ids = column.status_ids.filter((id) => id !== statusId)
        status_ids.splice(index ?? status_ids.length, 0, statusId)
        return { ...column, status_ids }
    })
}

export function unplaced<S extends { id: string }>(drafts: ColumnDraft[], statuses: S[]): S[] {
    const placed = new Set(drafts.flatMap((column) => column.status_ids))
    return statuses.filter((status) => !placed.has(status.id))
}
