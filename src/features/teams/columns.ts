import type { components } from '@/api/schema'

/*
┌─ teams ─────────────────────────────────────────
│  a team's board columns while they are being edited: plain rows, no Solid
├─ out ───────────────────────────────────────────
│      ColumnDraft          a column with a key that holds while it has no id
│      toDrafts, toBody     from and to the API's list
│      sameColumns          is anything left to save
│      addColumn · renameColumn · showColumn · removeColumn · moveColumn
│      placeStatus          puts a status at a place in a column, or in none
│      unplaced             the team's statuses that no column holds
│      rebase               my edits on top of someone else's save, when they do not clash
*/

type ColumnBody = components['schemas']['TeamColumnBody']

export type ColumnDraft = {
    key: string
    id: string | null
    name: string
    is_visible: boolean
    status_ids: string[]
}

/** The key of a column that was never saved is its place: the list it came from only grows. */
export function toDrafts(columns: ColumnBody[]): ColumnDraft[] {
    return columns.map((column, index) => ({
        key: column.id ?? `at:${index}`,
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

/** Adds an empty column at the end. */
export function addColumn(drafts: ColumnDraft[], name: string): ColumnDraft[] {
    let n = 1
    while (drafts.some((column) => column.key === `new:${n}`)) n += 1
    return [...drafts, { key: `new:${n}`, id: null, name: name.trim(), is_visible: true, status_ids: [] }]
}

const edited = (drafts: ColumnDraft[], key: string, change: Partial<ColumnDraft>) =>
    drafts.map((column) => (column.key === key ? { ...column, ...change } : column))

export const renameColumn = (drafts: ColumnDraft[], key: string, name: string) => edited(drafts, key, { name })
export const showColumn = (drafts: ColumnDraft[], key: string, is_visible: boolean) => edited(drafts, key, { is_visible })
export const removeColumn = (drafts: ColumnDraft[], key: string) => drafts.filter((column) => column.key !== key)

/** Puts a column at index `to` (clamped). */
export function moveColumn(drafts: ColumnDraft[], key: string, to: number): ColumnDraft[] {
    const moved = drafts.find((column) => column.key === key)
    if (!moved) return drafts
    const rest = removeColumn(drafts, key)
    rest.splice(Math.max(0, Math.min(to, rest.length)), 0, moved)
    return rest
}

/** Takes a status out of wherever it is and puts it at `index` of a column (the end when
 *  left out). A null `key` leaves it in no column. */
export function placeStatus(drafts: ColumnDraft[], statusId: string, key: string | null, index?: number): ColumnDraft[] {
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

/**
 * `mine`, edited from `base`, carried over to `theirs`, which the server now has. A status
 * that came or went since (added or deleted in the section above, usually) is taken on.
 * Null when anything else differs: that is another person's edit of the same columns, and
 * one of the two has to give way.
 */
export function rebase(base: ColumnDraft[], theirs: ColumnDraft[], mine: ColumnDraft[]): ColumnDraft[] | null {
    const before = new Set(base.flatMap((column) => column.status_ids))
    const now = new Set(theirs.flatMap((column) => column.status_ids))
    const without = (columns: ColumnDraft[], keep: Set<string>) =>
        columns.map((column) => ({ ...column, status_ids: column.status_ids.filter((id) => keep.has(id)) }))

    // A new status with nowhere to go gets a column of its own, at the end.
    const made = theirs.filter(
        (column) => !base.some((old) => old.key === column.key) && column.status_ids.length > 0 && column.status_ids.every((id) => !before.has(id)),
    )
    const rest = theirs.filter((column) => !made.includes(column))
    if (!sameColumns(without(base, now), without(rest, before))) return null

    // A status that is in no column of mine but was in base's was taken out by me, not deleted.
    const gone = new Set([...before].filter((id) => !now.has(id)))
    let next = mine.map((column) => ({ ...column, status_ids: column.status_ids.filter((id) => !gone.has(id)) }))
    const placed = new Set(next.flatMap((column) => column.status_ids))
    for (const column of made) next = [...next, { ...column, status_ids: column.status_ids.filter((id) => !placed.has(id)) }]
    for (const column of rest) {
        for (const id of column.status_ids) if (!before.has(id) && !placed.has(id)) next = placeStatus(next, id, column.key)
    }
    return next
}
