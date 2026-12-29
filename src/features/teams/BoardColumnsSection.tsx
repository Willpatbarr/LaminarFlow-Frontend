import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { Icon } from '@/components/ui/icons/Icon'
import { Input } from '@/components/ui/Input'
import { MoveButtons } from '@/components/ui/MoveButtons'
import { Select } from '@/components/ui/Select'
import { StatusPill } from '@/components/ui/StatusPill'
import { can, denial } from '@/features/auth'
import { nameCount, overMessage } from '@/features/tickets/limits'
import { hueFor, isStarted } from '@/features/tickets/statusLook'
import { isTempId, statusesForTeam, sync, type Status } from '@/sync'

import { readTeamColumns, saveTeamColumns, type ColumnsResult } from './api'
import {
    addColumn,
    moveColumn,
    placeStatus,
    rebase,
    removeColumn,
    renameColumn,
    sameColumns,
    showColumn,
    toBody,
    toDrafts,
    unplaced,
    type ColumnDraft,
} from './columns'
import './teams.css'

/*
┌─ teams ─────────────────────────────────────────
│  team settings' "Board columns": the columns every board of the team has, and
│  the statuses in each, in order
├─ out ───────────────────────────────────────────
│      BoardColumnsSection   <BoardColumnsSection teamId />
│      COLUMN_MESSAGES       every sentence, for the Mac app to match
*/
// Unlike the sections around it, nothing here is sent until Save. A save changes every
// board of the team, and taking a column apart passes through states nobody wants on
// their screen. It is one call with the whole list (ADR 0012), so it needs a connection
// and does not go through the outbox.
//
// The list is read again whenever the team's boards or statuses change under it. Edits in
// progress are carried over when they can be (`rebase`), and otherwise the person chooses.

export const COLUMN_MESSAGES = {
    heading: 'Board columns',
    help: 'Every board in this team has these columns. Tickets are grouped by status, in the order the statuses have here. A ticket moved to a column gets its first status.',
    loading: 'Loading the columns…',
    offline: "Board columns need a connection. Try again when you're online.",
    server: "Couldn't load the columns. Try again in a moment.",
    differ: (differ: number, boards: number) =>
        `${differ} of this team's ${boards} boards ${differ === 1 ? 'has' : 'have'} different columns now. Saving gives them all the ones below.`,
    empty: 'No statuses. Drag one here, or pick this column next to a status.',
    unplaced: 'Not on the board',
    unplacedHelp: 'Tickets with these statuses are on no board.',
    blank: 'Give the column a name.',
    unsaved: 'You have changes that are not saved.',
    saved: 'Columns saved.',
    saveOffline: "Not saved: you're offline. Your changes are still here.",
    saveFailed: "Couldn't save the columns. Your changes are still here; try again in a moment.",
    moved: 'The columns changed while you were editing. Your changes are on top of the new ones: check them, then save again.',
    clash: 'Someone else changed these columns. Load theirs to go on; your unsaved changes will be lost.',
} as const

const NOWHERE = ''

type Loaded = { version: number; base: ColumnDraft[]; boards: number; differ: number }

export function BoardColumnsSection(props: { teamId: string }) {
    const [loaded, setLoaded] = createSignal<Loaded | null>(null)
    const [drafts, setDrafts] = createSignal<ColumnDraft[]>([])
    const [problem, setProblem] = createSignal('')
    const [clash, setClash] = createSignal(false)
    const [saving, setSaving] = createSignal(false)
    const [note, setNote] = createSignal('')
    const [newName, setNewName] = createSignal('')
    const [draggedStatus, dragStatus] = createSignal<string | null>(null)
    const [draggedColumn, dragColumn] = createSignal<string | null>(null)

    let alive = true
    // The team and the read the screen waits for: an older answer is dropped.
    let shownFor = ''
    let latest = 0
    onCleanup(() => {
        alive = false
    })

    // One the server has not confirmed yet cannot be put in a column.
    const statuses = createMemo(() => statusesForTeam(props.teamId).filter((status) => !isTempId(status.id)))
    const left = () => unplaced(drafts(), statuses())
    const dirty = () => {
        const now = loaded()
        return now !== null && !sameColumns(now.base, drafts())
    }
    const blank = () => drafts().some((column) => column.name.trim() === '')
    const tooLong = () => drafts().some((column) => overMessage('Name', nameCount(column.name)))
    const denied = () => denial('team:write', "change this team's boards")
    const locked = () => denied() !== undefined || saving()

    function edit(next: ColumnDraft[]) {
        setNote('')
        setDrafts(next)
    }

    /** Shows what the server has, keeping edits in progress when they do not clash. */
    function take(result: ColumnsResult, keepEdits: boolean) {
        if (!result.ok) {
            // A read that fails behind a list on screen leaves it: Save will say.
            if (!untrack(loaded)) setProblem(result.reason === 'offline' ? COLUMN_MESSAGES.offline : COLUMN_MESSAGES.server)
            return
        }
        const { version, columns, boards, differ } = result.columns
        const base = toDrafts(columns)
        const before = untrack(loaded)
        const mine = untrack(drafts)
        let next = base
        if (keepEdits && before && !sameColumns(before.base, mine)) {
            const carried = rebase(before.base, base, mine)
            if (!carried) {
                setClash(true)
                return
            }
            next = carried
        }
        setProblem('')
        setClash(false)
        setLoaded({ version, base, boards, differ })
        setDrafts(next)
    }

    async function load(teamId: string, keepEdits: boolean) {
        const read = (latest += 1)
        const result = await readTeamColumns(teamId)
        if (alive && read === latest) take(result, keepEdits)
    }

    // What this device holds of the team's boards and statuses, as one string: when it
    // changes, the server's list may have.
    const held = createMemo(() => {
        const projects = new Set(sync.projects.filter((project) => project.team_id === props.teamId).map((project) => project.id))
        const boards = sync.boards
            .filter((board) => projects.has(board.project_id))
            .map((board) => board.columns.map((column) => [column.id, column.name, column.position, column.is_visible, column.status_ids]))
        return JSON.stringify([boards, statuses().map((status) => status.id)])
    })
    createEffect(
        () => [props.teamId, held()] as const,
        ([teamId]) => {
            const moved = teamId !== shownFor
            shownFor = teamId
            if (moved) {
                setLoaded(null)
                setDrafts([])
                setNote('')
                setProblem('')
                setClash(false)
            }
            // While a save is on its way its own answer is the newer one.
            if (!untrack(saving)) void load(teamId, !moved)
        },
    )

    async function save() {
        const now = loaded()
        if (!now || locked() || blank() || tooLong()) return
        const teamId = shownFor
        setSaving(true)
        setNote('')
        const result = await saveTeamColumns(teamId, now.version, toBody(drafts()))
        if (!alive) return
        setSaving(false)
        if (teamId !== shownFor) return
        if (result.ok) {
            latest += 1 // a read that began before the save is out of date
            take(result, false)
            setNote(COLUMN_MESSAGES.saved)
        } else if (result.reason === 'stale') {
            // Carried over if it can be, for the person to look at and save again.
            await load(teamId, true)
            if (alive && !clash()) setNote(COLUMN_MESSAGES.moved)
        } else {
            setNote(result.message ?? (result.reason === 'offline' ? COLUMN_MESSAGES.saveOffline : COLUMN_MESSAGES.saveFailed))
        }
    }

    function dropOn(key: string | null, index?: number) {
        const status = draggedStatus()
        const column = draggedColumn()
        dragStatus(null)
        dragColumn(null)
        if (locked()) return
        if (status) edit(placeStatus(drafts(), status, key, index))
        else if (column && key && column !== key) edit(moveColumn(drafts(), column, drafts().findIndex((other) => other.key === key)))
    }

    function add() {
        const name = newName().trim()
        if (!name || overMessage('Name', nameCount(name)) || locked()) return
        edit(addColumn(drafts(), name))
        setNewName('')
    }

    // Accessors, not values: a row stays mounted while its place changes.
    const statusRow = (status: () => Status, column: () => ColumnDraft | null, index: () => number) => (
        <StatusRow
            status={status()}
            column={column()}
            columns={drafts()}
            index={index()}
            locked={locked()}
            denied={denied()}
            dragging={draggedStatus() === status().id}
            onDragStart={() => dragStatus(status().id)}
            onDragEnd={() => dragStatus(null)}
            onDrop={() => dropOn(column()?.key ?? null, index())}
            onPlace={(key, at) => edit(placeStatus(drafts(), status().id, key, at))}
        />
    )
    const found = (id: string) => statuses().find((status) => status.id === id)

    return (
        <section class="settings__section board-columns" aria-labelledby="board-columns-heading">
            <h2 id="board-columns-heading" class="t-section">
                {COLUMN_MESSAGES.heading}
            </h2>
            <p class="t-meta">{COLUMN_MESSAGES.help}</p>

            <Show when={!loaded()}>
                <Show
                    when={problem()}
                    fallback={
                        <p class="t-meta" role="status">
                            {COLUMN_MESSAGES.loading}
                        </p>
                    }
                >
                    <p class="t-body board-columns__problem" role="alert">
                        {problem()}
                    </p>
                    <div>
                        <Button variant="secondary" onClick={() => void load(shownFor, false)}>
                            Try again
                        </Button>
                    </div>
                </Show>
            </Show>

            <Show when={loaded()}>
                {(now) => (
                    <>
                        <Show when={now().differ > 0}>
                            <p class="t-body board-columns__differ">{COLUMN_MESSAGES.differ(now().differ, now().boards)}</p>
                        </Show>

                        <ol class="board-columns__list" aria-label="Column order">
                            <For each={drafts()} keyed={(column) => column.key}>
                                {(column, index) => {
                                    const name = () => column().name.trim() || 'new column'
                                    return (
                                        <li
                                            class="board-columns__column"
                                            aria-label={name()}
                                            data-dragging={draggedColumn() === column().key ? 'true' : undefined}
                                            onDragOver={(event) => event.preventDefault()}
                                            onDrop={(event) => {
                                                event.preventDefault()
                                                dropOn(column().key)
                                            }}
                                        >
                                            <div class="board-columns__head">
                                                <span
                                                    class="status-editor__handle"
                                                    draggable={locked() ? 'false' : 'true'}
                                                    aria-hidden="true"
                                                    title="Drag to reorder"
                                                    onDragStart={(event) => {
                                                        event.dataTransfer?.setData('text/plain', column().key)
                                                        dragColumn(column().key)
                                                    }}
                                                    onDragEnd={() => dragColumn(null)}
                                                >
                                                    <Icon name="drag" size={16} />
                                                </span>
                                                <div class="board-columns__name">
                                                    <Input
                                                        label={`Name of column ${index() + 1}`}
                                                        hideLabel
                                                        value={column().name}
                                                        onInput={(text) => edit(renameColumn(drafts(), column().key, text))}
                                                        readOnly={locked()}
                                                        error={
                                                            column().name.trim() === ''
                                                                ? COLUMN_MESSAGES.blank
                                                                : overMessage('Name', nameCount(column().name))
                                                        }
                                                    />
                                                </div>
                                                <span class="board-columns__actions">
                                                    <label class="board-columns__shown t-body" for={`column-shown-${column().key}`}>
                                                        <Checkbox
                                                            id={`column-shown-${column().key}`}
                                                            aria-label={`Show ${name()} on boards`}
                                                            checked={column().is_visible}
                                                            disabled={locked()}
                                                            onChange={(event) => edit(showColumn(drafts(), column().key, event.currentTarget.checked))}
                                                        />
                                                        Shown
                                                    </label>
                                                    <MoveButtons
                                                        name={`column ${name()}`}
                                                        first={index() === 0}
                                                        last={index() === drafts().length - 1}
                                                        disabledReason={denied()}
                                                        onMove={(by) => !locked() && edit(moveColumn(drafts(), column().key, index() + by))}
                                                    />
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        disabledReason={denied()}
                                                        aria-label={`Delete column ${name()}`}
                                                        onClick={() => !locked() && edit(removeColumn(drafts(), column().key))}
                                                    >
                                                        Delete
                                                    </Button>
                                                </span>
                                            </div>
                                            <ul class="board-columns__statuses" aria-label={`Statuses in ${name()}`}>
                                                <For each={column().status_ids.filter(found)} keyed={(id) => id}>
                                                    {(id, at) => <Show when={found(id())}>{(status) => statusRow(status, column, at)}</Show>}
                                                </For>
                                            </ul>
                                            <Show when={column().status_ids.length === 0}>
                                                <p class="t-meta board-columns__empty">{COLUMN_MESSAGES.empty}</p>
                                            </Show>
                                        </li>
                                    )
                                }}
                            </For>
                        </ol>

                        <Show when={left().length > 0 || draggedStatus()}>
                            <div
                                class="board-columns__column board-columns__column--none"
                                onDragOver={(event) => event.preventDefault()}
                                onDrop={(event) => {
                                    event.preventDefault()
                                    if (draggedStatus()) dropOn(null)
                                }}
                            >
                                <p class="t-body board-columns__none-title">{COLUMN_MESSAGES.unplaced}</p>
                                <p class="t-meta board-columns__empty">{COLUMN_MESSAGES.unplacedHelp}</p>
                                <ul class="board-columns__statuses" aria-label={COLUMN_MESSAGES.unplaced}>
                                    <For each={left()} keyed={(status) => status.id}>
                                        {(status, at) => statusRow(status, () => null, at)}
                                    </For>
                                </ul>
                            </div>
                        </Show>

                        <form
                            class="board-columns__new"
                            aria-label="Add a column"
                            onSubmit={(event) => {
                                event.preventDefault()
                                add()
                            }}
                        >
                            <Input label="New column name" value={newName()} onInput={setNewName} error={overMessage('Name', nameCount(newName()))} />
                            <Button type="submit" variant="secondary" disabled={newName().trim() === ''} disabledReason={denied()}>
                                Add column
                            </Button>
                        </form>

                        <Show when={clash()}>
                            <p class="t-body board-columns__problem" role="alert">
                                {COLUMN_MESSAGES.clash}
                            </p>
                            <div>
                                <Button variant="secondary" onClick={() => void load(shownFor, false)}>
                                    Load their columns
                                </Button>
                            </div>
                        </Show>

                        <div class="board-columns__save">
                            <Button
                                disabled={saving() || clash() || blank() || tooLong() || (!dirty() && now().differ === 0)}
                                disabledReason={denied()}
                                onClick={() => void save()}
                            >
                                {saving() ? 'Saving…' : 'Save columns'}
                            </Button>
                            <Show when={dirty() && !saving() && !clash()}>
                                <Button variant="ghost" onClick={() => edit(now().base)}>
                                    Discard changes
                                </Button>
                            </Show>
                            <p class="t-meta" role="status">
                                {note() || (dirty() && can('team:write') ? COLUMN_MESSAGES.unsaved : '')}
                            </p>
                        </div>
                    </>
                )}
            </Show>
        </section>
    )
}

type StatusRowProps = {
    status: Status
    /** The column it is in, or null for none. */
    column: ColumnDraft | null
    columns: ColumnDraft[]
    index: number
    locked: boolean
    denied: string | undefined
    dragging: boolean
    onDragStart: () => void
    onDragEnd: () => void
    onDrop: () => void
    onPlace: (key: string | null, index?: number) => void
}

function StatusRow(props: StatusRowProps) {
    return (
        <li
            class="board-columns__status"
            data-dragging={props.dragging ? 'true' : undefined}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
                event.preventDefault()
                event.stopPropagation()
                props.onDrop()
            }}
        >
            <span
                class="status-editor__handle"
                draggable={props.locked ? 'false' : 'true'}
                aria-hidden="true"
                title="Drag to another place or column"
                onDragStart={(event) => {
                    event.dataTransfer?.setData('text/plain', props.status.id)
                    props.onDragStart()
                }}
                onDragEnd={() => props.onDragEnd()}
            >
                <Icon name="drag" size={16} />
            </span>
            <StatusPill label={props.status.name} hue={hueFor(props.status.color)} active={isStarted(props.status)} />
            <span class="board-columns__pick">
                <Select
                    label={`Column for ${props.status.name}`}
                    hideLabel
                    value={props.column?.key ?? NOWHERE}
                    options={[
                        ...props.columns.map((column) => ({ value: column.key, label: column.name.trim() || 'New column' })),
                        { value: NOWHERE, label: COLUMN_MESSAGES.unplaced },
                    ]}
                    onChange={(key) => props.onPlace(key === NOWHERE ? null : key)}
                    disabled={props.locked}
                />
            </span>
            <Show when={props.column}>
                {(column) => (
                    <span class="board-columns__actions">
                        <MoveButtons
                            name={`status ${props.status.name}`}
                            first={props.index === 0}
                            last={props.index === column().status_ids.length - 1}
                            disabledReason={props.denied}
                            onMove={(by) => !props.locked && props.onPlace(column().key, props.index + by)}
                        />
                    </span>
                )}
            </Show>
        </li>
    )
}
