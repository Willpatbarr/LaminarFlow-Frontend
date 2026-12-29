import { createSignal, For, Show, untrack } from 'solid-js'

import { can, denial } from '@/features/auth'
import { Button } from '@/components/ui/Button'
import { MoveButtons } from '@/components/ui/MoveButtons'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { RowMenu, RowMenuItem } from '@/components/ui/RowMenu'
import { Select } from '@/components/ui/Select'
import { StatusPill } from '@/components/ui/StatusPill'
import { useNarrowScreen } from '@/components/ui/useNarrowScreen'
import {
    createStatus,
    deleteStatus,
    discard,
    isTempId,
    statusesForTeam,
    statusHead,
    sync,
    updateBoard,
    updateStatus,
    type Status,
} from '@/sync'

import { columnOfStatus, columnsAfterStatusRename } from '../board'
import { deleteStatusWithUndo } from './DeletedStatusToast'
import { COLOURS, hueFor, isStarted } from '../statusLook'
import { nameCount, overMessage } from '../limits'
import { Icon } from '@/components/ui/icons/Icon'
import './StatusEditor.css'

/*
┌─ tickets ───────────────────────────────────────
│  StatusEditor: rename, add, reorder and delete one team's statuses (LAM-95)
├─ out ───────────────────────────────────────────
│      StatusEditor   <StatusEditor teamId={…} />  - a self-contained section
│      reorderedIds   the ids after moving one to a new place (pure, for tests)
│      CATEGORIES · deletion · DeleteStatusDialog · StatusProblem
│                     shared with team settings, where statuses are cards in their columns
├─ example ───────────────────────────────────────
│      the board's column menu (LAM-107) renders it in a Modal:
│      <Modal title="Statuses"><StatusEditor teamId={…} /></Modal>
*/
// Every change goes through the sync engine's `status` entity, so it shows at
// once, works offline and is sent in order with everything else. The editor
// holds no copy of the statuses: it reads `statusesForTeam` and writes
// `createStatus` / `updateStatus` / `deleteStatus`, and so can be mounted
// anywhere, more than once, without the copies disagreeing.
//
// A status's place is its `position`. A move renumbers the team 1..n and
// updates only the statuses whose number changed; the engine sends that as one
// reorder (see entities/status.ts). Drag the handle, or use the Move buttons -
// dragging has no keyboard form of its own.

export const CATEGORIES = [
    { value: 'not_started', label: 'Not started' },
    { value: 'in_progress', label: 'In progress' },
    { value: 'done', label: 'Done' },
]

/** `ids` with `id` taken out and put back at index `to` (clamped). */
export function reorderedIds(ids: string[], id: string, to: number): string[] {
    const rest = ids.filter((candidate) => candidate !== id)
    rest.splice(Math.max(0, Math.min(to, rest.length)), 0, id)
    return rest
}

/**
 * The status the deleted one's tickets move to by default (LAM-219): the first
 * of `choices` (in position order) in the same category, else the first one,
 * else ''. `choices` must already leave out the deleted status.
 */
export function defaultMoveTarget(deleted: Pick<Status, 'category'>, choices: Pick<Status, 'id' | 'category'>[]): string {
    return (choices.find((choice) => choice.category === deleted.category) ?? choices[0])?.id ?? ''
}

/**
 * What deleting a status takes. `choices` are where its tickets may go and `count` how many
 * open ones use it. `atOnce`: nothing open does, so it goes without a question and with an
 * Undo toast (LKIT-34); archived tickets in it go where a person would most likely have sent
 * them (`moveTo`). In use, the team's last status, or before the server's lists have come in
 * (the tickets held may not be all of them yet): ask first.
 */
export function deletion(status: Status): { choices: Status[]; count: number; atOnce: boolean; moveTo: string | null } {
    const choices = statusesForTeam(status.team_id).filter((other) => other.id !== status.id && !isTempId(other.id))
    const count = sync.tickets.filter((ticket) => ticket.status_id === status.id).length
    return { choices, count, atOnce: sync.hydrated && count === 0 && choices.length > 0, moveTo: defaultMoveTarget(status, choices) || null }
}

// A row's control that opens the delete: its Delete button, or its ⋯ menu on a phone.
const ROW_DELETE = '.status-editor__actions > button:last-child, .row-menu__trigger'

type StatusEditorProps = {
    teamId: string
}

export function StatusEditor(props: StatusEditorProps) {
    const statuses = () => statusesForTeam(props.teamId)
    const [dragging, setDragging] = createSignal<string | null>(null)
    const [deleting, setDeleting] = createSignal<Status | null>(null)

    async function place(id: string, to: number) {
        const order = reorderedIds(
            statuses().map((status) => status.id),
            id,
            to,
        )
        const byId = new Map(statuses().map((status) => [status.id, status]))
        for (const [index, next] of order.entries()) {
            if (byId.get(next)?.position !== index + 1) await updateStatus(next, { position: index + 1 })
        }
    }

    const [announcement, setAnnouncement] = createSignal('')
    let list: HTMLUListElement | undefined

    async function confirmDelete(status: Status, moveTo: string | null, offerUndo = false) {
        // The row that had the focus goes away: the one after it takes it, else the
        // one before (LFW-111). Found now, while the deleted row still has a place.
        const at = statuses().findIndex((other) => other.id === status.id)
        const beside = list?.children[at + 1] ?? list?.children[at - 1]
        const name = status.name
        setDeleting(null)
        // Emptied first, so that a second delete is announced too.
        setAnnouncement('')
        if (!(await (offerUndo ? deleteStatusWithUndo(status, moveTo) : deleteStatus(status.id, moveTo)))) return
        setAnnouncement(`Deleted ${name}.`)
        // With no row left, the field that adds one.
        const next = beside?.querySelector<HTMLElement>(ROW_DELETE) ?? list?.parentElement?.querySelector<HTMLElement>('.status-editor__new input')
        next?.focus()
    }

    function askDelete(status: Status) {
        const { atOnce, moveTo } = deletion(status)
        if (atOnce) void confirmDelete(status, moveTo, true)
        else setDeleting(status)
    }

    return (
        <section class="status-editor" aria-label="Statuses">
            <ul
                ref={(el) => {
                    list = el
                }}
                class="status-editor__list"
                aria-label="Status order"
            >
                <For each={statuses()} keyed={(status) => status.id}>
                    {(status, index) => (
                        <StatusRow
                            status={status()}
                            first={index() === 0}
                            last={index() === statuses().length - 1}
                            dragging={dragging() === status().id}
                            onDragStart={() => setDragging(status().id)}
                            onDragEnd={() => setDragging(null)}
                            onDropOn={() => {
                                const moved = dragging()
                                setDragging(null)
                                if (moved && moved !== status().id) void place(moved, index())
                            }}
                            onMove={(by) => void place(status().id, index() + by)}
                            onMoveTo={(to) => void place(status().id, to)}
                            onDelete={() => askDelete(status())}
                        />
                    )}
                </For>
            </ul>
            <Show when={statuses().length === 0}>
                <p class="status-editor__empty t-meta">This team has no statuses. Add one below.</p>
            </Show>

            <NewStatus teamId={props.teamId} next={() => Math.max(0, ...statuses().map((status) => status.position)) + 1} />

            <Show when={deleting()} keyed>
                {(status) => (
                    <DeleteStatusDialog
                        status={status}
                        onConfirm={(moveTo) => void confirmDelete(status, moveTo)}
                        onClose={() => setDeleting(null)}
                    />
                )}
            </Show>
            <p class="visually-hidden" role="status">
                {announcement()}
            </p>
        </section>
    )
}

// The server stores a column's name apart from its status's, so the boards' columns
// that follow the status are renamed with it (LFW-64).
async function rename(status: Status, name: string) {
    const was = { id: status.id, name: status.name }
    if (!(await updateStatus(was.id, { name })) || !can('ticket:write')) return
    for (const board of sync.boards) {
        const columns = columnsAfterStatusRename(board.columns, was, name)
        if (columns) await updateBoard(board.id, { columns })
    }
}

type StatusRowProps = {
    status: Status
    first: boolean
    last: boolean
    dragging: boolean
    onDragStart: () => void
    onDragEnd: () => void
    onDropOn: () => void
    onMove: (by: number) => void
    onMoveTo: (index: number) => void
    onDelete: () => void
}

function StatusRow(props: StatusRowProps) {
    // The text being typed, or null while the row shows the saved name.
    const [draft, setDraft] = createSignal<string | null>(null)
    const narrow = useNarrowScreen()
    const moveDenied = () => denial('team:write', 'change statuses')
    const name = () => draft() ?? props.status.name
    // The hue of the row; an older hex shows as the hue it is drawn in.
    const colour = () => hueFor(props.status.color)
    const recolourDenied = () => denial('team:write', 'recolour statuses')
    const recategoriseDenied = () => denial('team:write', 'change status categories')
    const tooLong = () => overMessage('Name', nameCount(name()))

    function commit() {
        const text = draft()?.trim()
        setDraft(null)
        if (text && text !== props.status.name && !overMessage('Name', nameCount(text))) {
            void rename(props.status, text)
        }
    }

    return (
        <li
            class="status-editor__row"
            data-compact={narrow() ? 'true' : undefined}
            data-dragging={props.dragging ? 'true' : undefined}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
                event.preventDefault()
                props.onDropOn()
            }}
        >
            <Show when={!narrow()}>
            <span
                class="status-editor__handle"
                draggable="true"
                aria-hidden="true"
                title="Drag to reorder"
                onDragStart={(event) => {
                    event.dataTransfer?.setData('text/plain', props.status.id)
                    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
                    props.onDragStart()
                }}
                onDragEnd={() => props.onDragEnd()}
            >
                <Icon name="drag" size={16} />
            </span>
            </Show>
            <StatusPill label={props.status.name} hue={hueFor(props.status.color)} active={isStarted(props.status)} />
            <form
                class="status-editor__name"
                onSubmit={(event) => {
                    event.preventDefault()
                    commit()
                }}
            >
                <Input
                    label={`Name of ${props.status.name}`}
                    hideLabel
                    value={name()}
                    onInput={setDraft}
                    onBlur={commit}
                    readOnly={!can('team:write')}
                    error={tooLong()}
                />
            </form>
            <Show
                when={!narrow()}
                fallback={
                    <RowMenu label={`Actions for ${props.status.name}`}>
                        <p class="t-overline row-menu__head" aria-hidden="true">
                            Colour
                        </p>
                        <For each={COLOURS}>
                            {(option) => (
                                <RowMenuItem
                                    checked={colour() === option.value}
                                    label={`Colour ${option.label}`}
                                    disabledReason={recolourDenied()}
                                    onSelect={() => void updateStatus(props.status.id, { color: option.value })}
                                >
                                    <span class="row-menu__swatch" style={{ background: `var(--${option.value})` }} />
                                    {option.label}
                                    <Show when={colour() === option.value}>
                                        <Icon name="check" size={16} class="row-menu__check" />
                                    </Show>
                                </RowMenuItem>
                            )}
                        </For>
                        <hr class="row-menu__rule" />
                        <p class="t-overline row-menu__head" aria-hidden="true">
                            Category
                        </p>
                        <For each={CATEGORIES}>
                            {(option) => (
                                <RowMenuItem
                                    checked={props.status.category === option.value}
                                    label={`Category ${option.label}`}
                                    disabledReason={recategoriseDenied()}
                                    onSelect={() => void updateStatus(props.status.id, { category: option.value })}
                                >
                                    {option.label}
                                    <Show when={props.status.category === option.value}>
                                        <Icon name="check" size={16} class="row-menu__check" />
                                    </Show>
                                </RowMenuItem>
                            )}
                        </For>
                        <hr class="row-menu__rule" />
                        <RowMenuItem onSelect={() => props.onMoveTo(0)} disabledReason={moveDenied() ?? (props.first ? 'Already first' : undefined)}>
                            Move to top
                        </RowMenuItem>
                        <RowMenuItem onSelect={() => props.onMove(-1)} disabledReason={moveDenied() ?? (props.first ? 'Already first' : undefined)}>
                            Move up
                        </RowMenuItem>
                        <RowMenuItem onSelect={() => props.onMove(1)} disabledReason={moveDenied() ?? (props.last ? 'Already last' : undefined)}>
                            Move down
                        </RowMenuItem>
                        <RowMenuItem onSelect={() => props.onMoveTo(Number.MAX_SAFE_INTEGER)} disabledReason={moveDenied() ?? (props.last ? 'Already last' : undefined)}>
                            Move to bottom
                        </RowMenuItem>
                        <hr class="row-menu__rule" />
                        <RowMenuItem destructive onSelect={() => props.onDelete()} disabledReason={denial('team:write', 'delete statuses')}>
                            Delete
                        </RowMenuItem>
                    </RowMenu>
                }
            >
                <span class="status-editor__colour" title={recategoriseDenied()}>
                    <Select
                        label={`Category of ${props.status.name}`}
                        hideLabel
                        value={props.status.category}
                        options={CATEGORIES}
                        onChange={(value) => void updateStatus(props.status.id, { category: value })}
                        disabled={recategoriseDenied() !== undefined}
                    />
                </span>
                <span class="status-editor__colour" title={recolourDenied()}>
                    <Select
                        label={`Colour of ${props.status.name}`}
                        hideLabel
                        value={colour()}
                        options={COLOURS}
                        onChange={(value) => void updateStatus(props.status.id, { color: value })}
                        disabled={recolourDenied() !== undefined}
                    />
                </span>
                <span class="status-editor__actions">
                    <MoveButtons name={props.status.name} first={props.first} last={props.last} disabledReason={moveDenied()} onMove={props.onMove} />
                    <Button variant="ghost" size="sm" disabledReason={denial('team:write', 'delete statuses')} aria-label={`Delete ${props.status.name}`} onClick={() => props.onDelete()}>
                        Delete
                    </Button>
                </span>
            </Show>
            <StatusProblem statusId={props.status.id} />
        </li>
    )
}

/** Why the server refused the last change to a status, with a way to take it back. */
export function StatusProblem(props: { statusId: string }) {
    const head = () => statusHead(props.statusId)
    return (
        <Show when={head()?.state === 'failed' && head()} keyed>
            {(entry) => (
                <p class="status-editor__problem t-meta" role="alert">
                    {entry.kind === 'archive' ? 'Not deleted' : 'Not saved'}:{' '}
                    {entry.error?.errors[0]?.message ?? 'the server refused this change.'}{' '}
                    <button type="button" class="status-editor__link" onClick={() => void discard(entry.id)}>
                        Undo this change
                    </button>
                </p>
            )}
        </Show>
    )
}

function NewStatus(props: { teamId: string; next: () => number }) {
    const [name, setName] = createSignal('')
    const [category, setCategory] = createSignal('not_started')
    const [colour, setColour] = createSignal<string>(COLOURS[0].value)
    const tooLong = () => overMessage('Name', nameCount(name()))

    function add() {
        const text = name().trim()
        if (!text || tooLong()) return
        void createStatus({ team_id: props.teamId, name: text, color: colour(), category: category(), position: props.next() })
        setName('')
    }

    return (
        <form
            class="status-editor__new"
            aria-label="Add a status"
            onSubmit={(event) => {
                event.preventDefault()
                add()
            }}
        >
            <Input label="New status name" value={name()} onInput={setName} error={tooLong()} />
            <Select label="Category" value={category()} options={CATEGORIES} onChange={setCategory} disabled={!can('team:write')} />
            <Select label="Colour" value={colour()} options={COLOURS} onChange={setColour} disabled={!can('team:write')} />
            <Button
                type="submit"
                disabled={name().trim() === '' || tooLong() !== undefined}
                disabledReason={denial('team:write', 'add statuses')}
            >
                Add status
            </Button>
        </form>
    )
}

type DeleteDialogProps = {
    status: Status
    /** Called with the status the tickets move to, or null when there is none. */
    onConfirm: (moveTo: string | null) => void
    onClose: () => void
}

// Where the moved tickets show up (LAM-202): on each board of a project that has tickets
// in the status, the column that holds the status they move to. Deleting the status does
// not re-point it, so a board whose columns do not hold the target hides them.
function landings(statusId: string, targetId: string, teamId: string): string[] {
    const projects = sync.projects.filter(
        (project) => project.team_id === teamId && sync.tickets.some((ticket) => ticket.project_id === project.id && ticket.status_id === statusId),
    )
    const boards = sync.boards.filter((board) => projects.some((project) => project.id === board.project_id))
    const several = boards.length > 1
    return boards.map((board) => {
        const column = columnOfStatus(board, targetId)
        const where = several ? `On “${board.name}”: ` : 'On the board: '
        return column ? `${where}the “${column.name}” column.` : `${where}no column holds that status, so they will not show until you map it.`
    })
}

export function DeleteStatusDialog(props: DeleteDialogProps) {
    const choices = () => deletion(props.status).choices
    const count = () => deletion(props.status).count
    const [target, setTarget] = createSignal(untrack(() => defaultMoveTarget(props.status, choices())))
    const none = () => choices().length === 0
    // The server refuses a delete that would strand archived tickets, so they move too.
    const uses = () =>
        count() === 0
            ? 'No open ticket uses this status. Archived tickets that do move to the status you pick.'
            : `${count()} ${count() === 1 ? 'ticket uses' : 'tickets use'} this status. They move to the status you pick.`
    return (
        <Modal
            title={`Delete “${props.status.name}”`}
            consequence={
                none()
                    ? 'It is the team’s last status. It can only be deleted while no ticket exists.'
                    : uses()
            }
            confirm="Delete status"
            destructive
            onConfirm={() => props.onConfirm(target() || null)}
            onCancel={props.onClose}
        >
            <Show when={!none()}>
                <Select
                    label="Move tickets to"
                    value={target()}
                    options={choices().map((choice) => ({ value: choice.id, label: choice.name }))}
                    onChange={setTarget}
                />
                <Show when={target() && landings(props.status.id, target(), props.status.team_id).length > 0}>
                    <ul class="status-editor__landing t-meta" aria-label="Where the tickets land on the board">
                        <For each={landings(props.status.id, target(), props.status.team_id)}>{(line) => <li>{line}</li>}</For>
                    </ul>
                </Show>
            </Show>
        </Modal>
    )
}
