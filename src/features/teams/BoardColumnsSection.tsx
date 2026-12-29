import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Icon } from '@/components/ui/icons/Icon'
import { RowMenu, RowMenuItem } from '@/components/ui/RowMenu'
import { can, denial } from '@/features/auth'
import { CATEGORIES, DeleteStatusDialog, deletion, StatusProblem } from '@/features/tickets/components/StatusEditor'
import { deleteStatusWithUndo, madeOnServer } from '@/features/tickets/components/DeletedStatusToast'
import { hueFor, isStarted } from '@/features/tickets/statusLook'
import { createStatus, deleteStatus, isTempId, statusesForTeam, sync, updateStatus, type Status } from '@/sync'

import { readTeamColumns, saveTeamColumns, type TeamColumns } from './api'
import { ColumnDialog, DeleteColumnDialog, StatusDialog, type StatusChoice } from './BoardColumnsDialogs'
import {
    addColumn,
    firstColumn,
    moveColumn,
    newKey,
    placeStatus,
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
│  team settings' board: the columns every board of the team has, drawn as one,
│  with a card in each for the statuses it holds
├─ out ───────────────────────────────────────────
│      BoardColumnsSection   <BoardColumnsSection teamId />
│      COLUMN_MESSAGES       every sentence, for the Mac app to match
*/
// Each change is saved as it is made, like the rest of team settings. Columns are one call
// with the whole list and a version (ADR 0012), so they need a connection and do not go
// through the outbox; a status's name, colour and type do, as everywhere else.
//
// A change is kept as what it does to a list of columns, not as the list it made. So when
// someone else saved first, it is made again on theirs and sent again.
//
// Every status is always in a column. The server puts a new one in the first that is not
// hidden, and one this device has that no column holds yet is drawn there meanwhile.

export const COLUMN_MESSAGES = {
    heading: 'Board columns and statuses',
    help: 'Every board in this team has these columns. Drag a status to another column, or up and down to set the order its tickets are grouped in. A ticket moved to a column gets its first status.',
    loading: 'Loading the columns…',
    offline: "Board columns need a connection. Try again when you're online.",
    server: "Couldn't load the columns. Try again in a moment.",
    differ: (differ: number, boards: number) =>
        `${differ} of this team's ${boards} boards ${differ === 1 ? 'has' : 'have'} different columns. To edit columns here, first give every board the ones below. Tickets keep their status.`,
    adopt: 'Use these columns on every board',
    none: 'No columns yet. Add one, or add a status.',
    empty: 'Drag a status here',
    hidden: 'Hidden',
    lastColumn: 'A team needs at least one column',
    saving: 'Saving…',
    saved: 'Saved.',
    saveOffline: "Not saved: you're offline. The columns are back as they were.",
    saveFailed: "Couldn't save that. The columns are back as they were; try again in a moment.",
    moved: 'Someone else changed these columns, so that change was not made. These are the columns now.',
} as const

type Edit = (columns: ColumnDraft[]) => ColumnDraft[]
type Loaded = Pick<TeamColumns, 'version' | 'boards' | 'differ'> & { base: ColumnDraft[] }
type Open =
    | { kind: 'add-column' }
    | { kind: 'rename-column' | 'delete-column'; key: string }
    | { kind: 'add-status' }
    | { kind: 'edit-status' | 'delete-status'; id: string }

// Someone else's save is met by making the change again on theirs, this many times.
const TRIES = 3

export function BoardColumnsSection(props: { teamId: string }) {
    const [loaded, setLoaded] = createSignal<Loaded | null>(null)
    const [columns, setColumns] = createSignal<ColumnDraft[]>([])
    const [problem, setProblem] = createSignal('')
    const [note, setNote] = createSignal('')
    const [open, setOpen] = createSignal<Open | null>(null)
    const [draggedStatus, dragStatus] = createSignal<string | null>(null)
    const [draggedColumn, dragColumn] = createSignal<string | null>(null)
    const [over, setOver] = createSignal<string | null>(null)

    // What the signals above show, for the code between two awaits.
    let at: Loaded | null = null
    let now: ColumnDraft[] = []
    let waiting: Edit[] = []
    let saving = false
    // The server's list may have changed while a save was on its way.
    let readAgain = false
    let alive = true
    // The team and the read the screen waits for: an older answer is dropped.
    let shownFor = ''
    let latest = 0
    // The key each saved column has had here, so that a column being edited stays itself
    // when the save that gives it an id comes back.
    let keys = new Map<string, string>()
    // Deleted here. The server may not have been told yet, and then still lists them.
    const gone = new Set<string>()
    let addStatusButton: HTMLButtonElement | undefined
    onCleanup(() => {
        alive = false
    })

    const statuses = () => statusesForTeam(props.teamId)
    const found = (id: string) => statuses().find((status) => status.id === id)
    // A status no column holds yet is drawn at the end of the first.
    const cards = (column: ColumnDraft): Status[] => {
        const held = column.status_ids.map(found).filter((status) => status !== undefined)
        return firstColumn(columns())?.key === column.key ? [...held, ...unplaced(columns(), statuses())] : held
    }
    const denied = () => denial('team:write', "change this team's boards")
    const differs = () => (loaded()?.differ ?? 0) > 0
    /** Whether columns can be changed: not while the team's boards have different ones. */
    const locked = () => !can('team:write') || differs()

    function show(next: ColumnDraft[]) {
        now = next
        setColumns(next)
    }
    function take(body: TeamColumns, edits: Edit[]) {
        const base = toDrafts(body.columns, keys)
        at = { version: body.version, boards: body.boards, differ: body.differ, base }
        setLoaded(at)
        setProblem('')
        show(edits.reduce((list, edit) => edit(list), base))
    }

    async function load(teamId: string) {
        const read = (latest += 1)
        const result = await readTeamColumns(teamId)
        if (!alive || read !== latest || saving) return
        // A read that fails behind a list on screen leaves it: a save will say.
        if (result.ok) take(result.columns, waiting)
        else if (!at) setProblem(result.reason === 'offline' ? COLUMN_MESSAGES.offline : COLUMN_MESSAGES.server)
    }

    /** Makes a change, shows it, and saves it. `anyway` saves even when nothing differs. */
    function change(edit: Edit, anyway = false) {
        if (!at) return
        const next = edit(now)
        if (!anyway && sameColumns(next, now)) return
        show(next)
        waiting.push(edit)
        void save()
    }

    // One at a time; what is changed meanwhile goes in the next.
    async function save() {
        if (saving) return
        saving = true
        latest += 1 // a read under way is older than this
        setNote(COLUMN_MESSAGES.saving)
        const teamId = shownFor
        let tries = 0
        let said: string = COLUMN_MESSAGES.saved
        while (waiting.length > 0 && at) {
            const edits = waiting
            const sent = now.map((column) => ({
                ...column,
                status_ids: column.status_ids.filter((id) => !gone.has(id) || sync.statuses.some((status) => status.id === id)),
            }))
            waiting = []
            let result = await saveTeamColumns(teamId, at.version, toBody(sent))
            if (teamId !== shownFor || !alive) return
            if (result.ok) {
                result.columns.columns.forEach((column, index) => column.id && sent[index] && keys.set(column.id, sent[index].key))
                take(result.columns, waiting)
                tries = 0
                continue
            }
            const failure = result
            result = failure.reason === 'stale' || failure.reason === 'refused' ? await readTeamColumns(teamId) : failure
            if (teamId !== shownFor || !alive) return
            tries += 1
            if (result.ok && failure.reason === 'stale' && tries < TRIES) {
                const before = toDrafts(result.columns.columns, keys)
                const mine = [...edits, ...waiting]
                if (!sameColumns(mine.reduce((list, edit) => edit(list), before), before)) {
                    waiting = mine
                    take(result.columns, mine)
                    continue
                }
            }
            // Given up: the screen goes back to what the server has.
            waiting = []
            if (result.ok) take(result.columns, [])
            else show(at.base)
            said =
                failure.reason === 'stale'
                    ? COLUMN_MESSAGES.moved
                    : (failure.message ?? (failure.reason === 'offline' ? COLUMN_MESSAGES.saveOffline : COLUMN_MESSAGES.saveFailed))
        }
        saving = false
        setNote(said)
        if (readAgain) {
            readAgain = false
            void load(teamId)
        }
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
            if (teamId !== shownFor) {
                shownFor = teamId
                at = null
                waiting = []
                saving = false
                keys = new Map()
                setLoaded(null)
                show([])
                setNote('')
                setProblem('')
                setOpen(null)
            }
            if (saving) readAgain = true
            else void load(teamId)
        },
    )

    function dropOn(key: string, index?: number) {
        const status = draggedStatus()
        const column = draggedColumn()
        endDrag()
        if (locked()) return
        if (status) change((list) => placeStatus(list, status, key, index))
        else if (column && column !== key) {
            const to = now.findIndex((other) => other.key === key)
            change((list) => moveColumn(list, column, to))
        }
    }
    function endDrag() {
        dragStatus(null)
        dragColumn(null)
        setOver(null)
    }

    async function addStatus(choice: StatusChoice) {
        setOpen(null)
        const teamId = shownFor
        const made = await createStatus({
            team_id: teamId,
            name: choice.name,
            color: choice.color,
            category: choice.category,
            position: Math.max(0, ...statuses().map((status) => status.position)) + 1,
        })
        // A column names statuses by their real id. With none, the card says what went wrong.
        const id = await madeOnServer(made.id)
        if (!id || !alive || teamId !== shownFor || locked()) return
        await load(teamId)
        // Sent even when it is where the server put it: a save is what gives the team's
        // statuses the order they have here.
        change((list) => placeStatus(list, id, list.some((column) => column.key === choice.column) ? choice.column : (firstColumn(list)?.key ?? ''), choice.index), true)
    }

    function editStatus(status: Status, choice: StatusChoice) {
        const was = status.name
        const { id } = status
        setOpen(null)
        const patch = {
            ...(choice.name !== was && { name: choice.name }),
            ...(choice.color !== hueFor(status.color) && { color: choice.color }),
            ...(choice.category !== status.category && { category: choice.category }),
        }
        if (Object.keys(patch).length > 0) void updateStatus(id, patch)
        if (locked() || isTempId(id)) return
        change((list) => {
            // A column still named after its status goes on being (LFW-64).
            const named = list.map((column) => (column.name === was && column.status_ids.includes(id) ? { ...column, name: choice.name } : column))
            return placeStatus(named, id, choice.column, choice.index)
        })
    }

    async function removeStatus(status: Status, moveTo: string | null, offerUndo: boolean) {
        setOpen(null)
        const { id, name } = status
        gone.add(id)
        setNote('')
        if (!(await (offerUndo ? deleteStatusWithUndo(status, moveTo) : deleteStatus(id, moveTo)))) return
        setNote(`Deleted ${name}.`)
        addStatusButton?.focus() // the card that had the focus is gone
    }
    function askDelete(status: Status) {
        const { atOnce, moveTo } = deletion(status)
        if (atOnce) void removeStatus(status, moveTo, true)
        else setOpen({ kind: 'delete-status', id: status.id })
    }

    const openStatus = (kind: 'edit-status' | 'delete-status') => {
        const what = open()
        return what?.kind === kind && 'id' in what ? found(what.id) : undefined
    }
    const openColumn = (kind: 'rename-column' | 'delete-column') => {
        const what = open()
        return what?.kind === kind && 'key' in what ? columns().find((column) => column.key === what.key) : undefined
    }
    /** Where the dialogs may put a status: each column, and how many others it holds. */
    const places = (statusId?: string) =>
        columns().map((column) => ({
            key: column.key,
            name: column.name,
            others: cards(column).filter((status) => status.id !== statusId).length,
        }))

    return (
        <section class="settings__section board-columns" aria-labelledby="board-columns-heading">
            <div class="board-columns__top">
                <h2 id="board-columns-heading" class="t-section">
                    {COLUMN_MESSAGES.heading}
                </h2>
                <Show when={loaded()}>
                    <div class="board-columns__add">
                        <Button variant="secondary" disabled={differs()} disabledReason={denied()} onClick={() => setOpen({ kind: 'add-column' })}>
                            <Icon name="plus" size={16} />
                            Add column
                        </Button>
                        <Button
                            ref={(el) => {
                                addStatusButton = el
                            }}
                            variant="secondary"
                            disabledReason={denied()}
                            onClick={() => setOpen({ kind: 'add-status' })}
                        >
                            <Icon name="plus" size={16} />
                            Add status
                        </Button>
                    </div>
                </Show>
            </div>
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
                        <Button variant="secondary" onClick={() => void load(shownFor)}>
                            Try again
                        </Button>
                    </div>
                </Show>
            </Show>

            <Show when={differs() && loaded()}>
                {(boards) => (
                    <div class="board-columns__differ">
                        <p class="t-body">{COLUMN_MESSAGES.differ(boards().differ, boards().boards)}</p>
                        <Button variant="secondary" disabledReason={denied()} onClick={() => change((list) => list, true)}>
                            {COLUMN_MESSAGES.adopt}
                        </Button>
                    </div>
                )}
            </Show>

            <Show when={loaded()}>
                <Show when={columns().length === 0}>
                    <p class="t-meta">{COLUMN_MESSAGES.none}</p>
                </Show>
                <ol class="board-columns__board" aria-label="Columns">
                    <For each={columns()} keyed={(column) => column.key}>
                        {(column, index) => (
                            <li
                                class="board-columns__column"
                                aria-label={column().name}
                                data-hidden={column().is_visible ? undefined : 'true'}
                                data-dragging={draggedColumn() === column().key ? 'true' : undefined}
                                data-over={over() === column().key ? 'true' : undefined}
                                onDragOver={(event) => {
                                    if (!draggedStatus() && !draggedColumn()) return
                                    event.preventDefault()
                                    setOver(column().key)
                                }}
                                onDrop={(event) => {
                                    event.preventDefault()
                                    dropOn(column().key)
                                }}
                            >
                                <div
                                    class="board-columns__head"
                                    draggable={locked() ? 'false' : 'true'}
                                    onDragStart={(event) => {
                                        event.dataTransfer?.setData('text/plain', column().name)
                                        dragColumn(column().key)
                                    }}
                                    onDragEnd={endDrag}
                                >
                                    <h3 class="board-columns__name t-body">{column().name}</h3>
                                    <span class="t-meta">{column().is_visible ? cards(column()).length : COLUMN_MESSAGES.hidden}</span>
                                    <Show when={!locked()}>
                                        <RowMenu label={`Actions for column ${column().name}`}>
                                            <RowMenuItem onSelect={() => setOpen({ kind: 'rename-column', key: column().key })}>Rename…</RowMenuItem>
                                            <RowMenuItem
                                                disabledReason={index() === 0 ? 'Already first' : undefined}
                                                onSelect={() => change((list) => moveColumn(list, column().key, index() - 1))}
                                            >
                                                Move left
                                            </RowMenuItem>
                                            <RowMenuItem
                                                disabledReason={index() === columns().length - 1 ? 'Already last' : undefined}
                                                onSelect={() => change((list) => moveColumn(list, column().key, index() + 1))}
                                            >
                                                Move right
                                            </RowMenuItem>
                                            <RowMenuItem
                                                onSelect={() => {
                                                    const { key, is_visible } = column()
                                                    change((list) => showColumn(list, key, !is_visible))
                                                }}
                                            >
                                                {column().is_visible ? 'Hide on boards' : 'Show on boards'}
                                            </RowMenuItem>
                                            <hr class="row-menu__rule" />
                                            <RowMenuItem
                                                destructive
                                                disabledReason={columns().length === 1 ? COLUMN_MESSAGES.lastColumn : undefined}
                                                onSelect={() => {
                                                    const { key } = column()
                                                    if (cards(column()).length > 0) setOpen({ kind: 'delete-column', key })
                                                    else change((list) => removeColumn(list, key, null))
                                                }}
                                            >
                                                Delete
                                            </RowMenuItem>
                                        </RowMenu>
                                    </Show>
                                </div>
                                <ul class="board-columns__cards" aria-label={`Statuses in ${column().name}`}>
                                    <For each={cards(column())} keyed={(status) => status.id}>
                                        {(status, place) => (
                                            <li
                                                class="board-columns__slot"
                                                data-over={over() === status().id && draggedStatus() !== status().id ? 'true' : undefined}
                                                onDragOver={(event) => {
                                                    if (!draggedStatus()) return
                                                    event.preventDefault()
                                                    event.stopPropagation()
                                                    setOver(status().id)
                                                }}
                                                onDrop={(event) => {
                                                    if (!draggedStatus()) return
                                                    event.preventDefault()
                                                    event.stopPropagation()
                                                    if (draggedStatus() === status().id) endDrag()
                                                    else dropOn(column().key, place())
                                                }}
                                            >
                                                <StatusCard
                                                    status={status()}
                                                    draggable={!locked() && !isTempId(status().id)}
                                                    dragging={draggedStatus() === status().id}
                                                    onDragStart={() => dragStatus(status().id)}
                                                    onDragEnd={endDrag}
                                                    onOpen={() => setOpen({ kind: 'edit-status', id: status().id })}
                                                />
                                                <StatusProblem statusId={status().id} />
                                            </li>
                                        )}
                                    </For>
                                </ul>
                                <Show when={cards(column()).length === 0}>
                                    <p class="t-meta board-columns__empty">{COLUMN_MESSAGES.empty}</p>
                                </Show>
                            </li>
                        )}
                    </For>
                </ol>
                <p class="t-meta board-columns__note" role="status">
                    {note()}
                </p>
            </Show>

            <Show when={open()?.kind === 'add-column'}>
                <ColumnDialog
                    onClose={() => setOpen(null)}
                    onSave={(name) => {
                        const key = newKey()
                        setOpen(null)
                        change((list) => addColumn(list, key, name))
                    }}
                />
            </Show>
            <Show when={openColumn('rename-column')}>
                {(column) => (
                    <ColumnDialog
                        name={untrack(column).name}
                        onClose={() => setOpen(null)}
                        onSave={(name) => {
                            const { key } = column()
                            setOpen(null)
                            change((list) => renameColumn(list, key, name))
                        }}
                    />
                )}
            </Show>
            <Show when={openColumn('delete-column')}>
                {(column) => (
                    <DeleteColumnDialog
                        name={column().name}
                        count={cards(column()).length}
                        others={columns().filter((other) => other.key !== column().key)}
                        onClose={() => setOpen(null)}
                        onDelete={(to) => {
                            const { key } = column()
                            // Those only drawn here go too, which is a no-op for the rest.
                            const ids = cards(column()).map((status) => status.id).filter((id) => !isTempId(id))
                            setOpen(null)
                            change((list) => {
                                const target = list.some((other) => other.key === to) ? to : (firstColumn(list.filter((other) => other.key !== key))?.key ?? null)
                                return target === null ? list : ids.reduce((next, id) => placeStatus(next, id, target), removeColumn(list, key, target))
                            })
                        }}
                    />
                )}
            </Show>
            <Show when={open()?.kind === 'add-status'}>
                <StatusDialog
                    columns={differs() ? [] : places()}
                    column={untrack(() => firstColumn(columns())?.key ?? '')}
                    onClose={() => setOpen(null)}
                    onSave={(choice) => void addStatus(choice)}
                />
            </Show>
            <Show when={openStatus('edit-status')}>
                {(status) => (
                    <StatusDialog
                        status={status()}
                        columns={locked() || isTempId(status().id) ? [] : places(status().id)}
                        column={untrack(() => columns().find((column) => cards(column).some((one) => one.id === status().id))?.key ?? '')}
                        index={untrack(() => Math.max(0, ...columns().map((column) => cards(column).findIndex((one) => one.id === status().id))))}
                        onClose={() => setOpen(null)}
                        onSave={(choice) => editStatus(status(), choice)}
                        onDelete={() => askDelete(status())}
                    />
                )}
            </Show>
            <Show when={openStatus('delete-status')}>
                {(status) => (
                    <DeleteStatusDialog status={status()} onClose={() => setOpen(null)} onConfirm={(moveTo) => void removeStatus(status(), moveTo, false)} />
                )}
            </Show>
        </section>
    )
}

type StatusCardProps = {
    status: Status
    draggable: boolean
    dragging: boolean
    onDragStart: () => void
    onDragEnd: () => void
    onOpen: () => void
}

// Not a <button>: Firefox does not start a drag from inside one.
function StatusCard(props: StatusCardProps) {
    const type = () => CATEGORIES.find((category) => category.value === props.status.category)?.label
    const editable = () => can('team:write')
    return (
        <div
            class="board-columns__card"
            role={editable() ? 'button' : undefined}
            tabindex={editable() ? 0 : undefined}
            aria-label={editable() ? `Edit status ${props.status.name}` : undefined}
            data-dragging={props.dragging ? 'true' : undefined}
            draggable={props.draggable ? 'true' : 'false'}
            onDragStart={(event) => {
                event.stopPropagation()
                event.dataTransfer?.setData('text/plain', props.status.name)
                props.onDragStart()
            }}
            onDragEnd={() => props.onDragEnd()}
            onClick={() => editable() && props.onOpen()}
            onKeyDown={(event) => {
                if (!editable() || (event.key !== 'Enter' && event.key !== ' ')) return
                event.preventDefault()
                props.onOpen()
            }}
        >
            <span
                class="board-columns__dot"
                data-started={isStarted(props.status) ? 'true' : undefined}
                style={{ '--dot': `var(--${hueFor(props.status.color)}-fg)` }}
                aria-hidden="true"
            />
            <span class="board-columns__card-name t-body">{props.status.name}</span>
            <span class="board-columns__card-type t-meta">{type()}</span>
        </div>
    )
}
