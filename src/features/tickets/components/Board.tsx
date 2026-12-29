import { useLocation, useNavigate } from '@solidjs/router'
import { createMemo, createSignal, For, Show, untrack } from 'solid-js'

import { can, denial } from '@/features/auth'
import type { Summary } from '@/features/github/api'
import { CardStatus } from '@/features/github/CardStatus'
import { createProjectStatus } from '@/features/github/status'
import { useScope } from '@/features/shortcuts/registry'
import { Banner } from '@/components/ui/Banner'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Popover } from '@/components/ui/Popover'
import { StatusPill } from '@/components/ui/StatusPill'
import { Tooltip } from '@/components/ui/Tooltip'
import {
    archiveOnHold,
    boardHead,
    discard,
    statusesForProject,
    sync,
    ticketHead,
    ticketIdentifier,
    ticketSyncState,
    updateBoard,
    updateTicket,
    type Board as BoardRow,
    type BoardColumn,
    type Ticket,
} from '@/sync'

import {
    cardsOf,
    columnOfStatus,
    inOrder,
    lookStatus,
    moveColumn,
    dropIndex,
    placeIn,
    positionAt,
    renameColumn,
    setVisible,
    shownNames,
    statusFor,
    unmappedStatuses,
    withStatusIn,
} from '../board'
import { nameCount, overMessage } from '../limits'
import { fromSearch, type ListViewConfig } from '../listView/config'
import { matches } from '../listView/evaluate'
import { boardSearch, VIEW_PARAM, viewUrl } from '../savedViews/savedView'
import { hueFor, isStarted } from '../statusLook'
import type { Viewer } from '../viewer'
import { AssigneeMarker } from './AssigneeMarker'
import { MapStatuses } from './MapStatuses'
import { LabelChips } from './LabelChips'
import { ListControls } from './ListControls'
import { StatusEditor } from './StatusEditor'
import { SyncMarker } from './SyncMarker'
import { TicketId } from './TicketId'
import { ViewHeader } from './ViewHeader'
import { Icon } from '@/components/ui/icons/Icon'
import './board.css'
import { Checkbox } from '@/components/ui/Checkbox'

/*
┌─ tickets ───────────────────────────────────────
│  Board: the Kanban view of one project (LAM-107)
├─ out ───────────────────────────────────────────
│      Board   <Board board={…} viewer={…} />
├─ example ───────────────────────────────────────
│      drag a card to another column  →  one updateTicket({status_id, position}) on drop
│      Space lifts a focused card, arrows move it, Space drops it, Escape puts it back
*/
// A column shows the tickets of the statuses it maps to, grouped by status in the
// column's own order and by `position` within one. So a card moves up and down among the
// cards of its status, and one from another column joins the group of the first status.
// Nothing here keeps a copy of anything: columns come from the board row and
// cards from the ticket rows, both in the local store, so a move, a rename or
// a hide shows at once and is sent by the outbox like any other write.
//
// A drag (or a keyboard lift) is only a `lift` signal - which card, over which
// column, at which place - and the screen draws it. Nothing is written until
// the drop, and the drop is one `updateTicket`: the new status and the new
// position together. The server answers that as a single move.

type BoardProps = {
    board: BoardRow
    viewer: Viewer
}

type Lift = {
    ticketId: string
    columnId: string
    /** Where it would land among the column's other cards. */
    index: number
    by: 'mouse' | 'keyboard'
}

type Entry = { key: string; ticket: Ticket | null }

/** How many tickets with no status the banner names before it says "and N more". */
const NAMED_WITHOUT_STATUS = 5

export function Board(props: BoardProps) {
    const [lift, setLift] = createSignal<Lift | null>(null)
    const [said, say] = createSignal('')
    const [editingStatuses, setEditingStatuses] = createSignal(false)
    const [mapping, setMapping] = createSignal(false)
    let root: HTMLElement | undefined
    // The card keys below are handled on the card itself; this makes the help
    // sheet list them (they are declared in the shortcut registry).
    useScope('board')

    const navigate = useNavigate()
    const location = useLocation()

    const project = () => sync.projects.find((candidate) => candidate.id === props.board.project_id)
    const statuses = () => statusesForProject(props.board.project_id)
    const github = createProjectStatus(() => props.board.project_id)

    // The board's filter is in the address, as the list's whole view is
    // (listView/config.ts), and it is all of a board's view there is: its columns
    // are the board's own. `view=<id>` is the saved view it was opened from
    // (LAM-118). The filter is run here, over the rows this device holds.
    const viewId = () => new URLSearchParams(location.search).get(VIEW_PARAM) || null
    const config = createMemo<ListViewConfig>(() => ({ filter: fromSearch(new URLSearchParams(location.search)).config.filter }))
    const setFilter = (next: ListViewConfig) => navigate(`${location.pathname}?${boardSearch(next.filter, viewId())}`, { replace: true })
    const tickets = createMemo(() =>
        sync.tickets.filter((ticket) => ticket.project_id === props.board.project_id && matches(ticket, config().filter)),
    )
    const columns = () => inOrder(props.board.columns)
    const shown = () => columns().filter((column) => column.is_visible)
    const hidden = () => columns().filter((column) => !column.is_visible)
    const cards = (column: BoardColumn) => cardsOf(column, tickets(), props.board.columns)
    const others = (column: BoardColumn) => cards(column).filter((ticket) => ticket.id !== lift()?.ticketId)
    // A column with no status has nothing to set on a card dropped in it.
    const accepts = (column: BoardColumn) => column.status_ids.length > 0

    // Tickets no column shows because no column holds their status. A hidden
    // column's tickets are not counted: hiding them was asked for.
    const unplaced = () =>
        tickets().filter((ticket) => ticket.status_id && !columnOfStatus(props.board, ticket.status_id)).length
    const unmapped = () => unmappedStatuses(props.board, tickets(), statuses())
    // No column can take a ticket with no status, so these are named and linked instead (LFW-91).
    const withoutStatus = createMemo(() => tickets().filter((ticket) => !ticket.status_id))

    const head = () => boardHead(props.board.id)

    function save(next: BoardColumn[] | null) {
        if (next) void updateBoard(props.board.id, { columns: next })
    }

    // ── lifting, moving, dropping ───────────────────────────────────────────

    function lifted(ticket: Ticket, by: Lift['by']) {
        const column = columns().find((candidate) => ticket.status_id !== null && candidate.status_ids.includes(ticket.status_id))
        if (!column) return
        setLift({ ticketId: ticket.id, columnId: column.id, index: cards(column).findIndex((card) => card.id === ticket.id), by })
    }

    // The slot the card would really take: within its status's group.
    function nearest(ticketId: string, to: { columnId: string; index: number }): number {
        const column = columns().find((candidate) => candidate.id === to.columnId)
        const ticket = tickets().find((candidate) => candidate.id === ticketId)
        const statusId = column && ticket && statusFor(column, ticket)
        return statusId ? placeIn(column, others(column), statusId, to.index).index : to.index
    }

    // Returns the lift as it is after the step: reading `lift()` right after the
    // write still gives the one before it.
    function steer(next: Omit<Lift, 'ticketId' | 'by'>): Lift | null {
        const now = lift()
        if (!now) return now
        const index = nearest(now.ticketId, next)
        if (now.columnId === next.columnId && now.index === index) return now
        const moved = { ...now, ...next, index }
        setLift(moved)
        return moved
    }

    function where(l: Lift) {
        const column = columns().find((candidate) => candidate.id === l.columnId)
        return column ? `${column.name}, position ${l.index + 1} of ${others(column).length + 1}` : ''
    }

    function drop() {
        const l = lift()
        setLift(null)
        if (!l) return
        const ticket = tickets().find((candidate) => candidate.id === l.ticketId)
        const column = columns().find((candidate) => candidate.id === l.columnId)
        if (!ticket || !column) return
        const statusId = statusFor(column, ticket)
        if (!statusId) return
        // Dropped where it already is: nothing to write.
        const before = cards(column).findIndex((card) => card.id === ticket.id)
        if (before === l.index && statusId === ticket.status_id) return

        const moved = moveCard(ticket, column, statusId, l.index)
        if (l.by === 'keyboard') {
            // The card is rebuilt in its new column; keep the keyboard where it was.
            void moved.then(() =>
                requestAnimationFrame(() =>
                    root?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(ticket.id)}"]`)?.focus(),
                ),
            )
        }
    }

    // The one write behind every move: a drag's drop, a lifted card's drop and
    // the card menu. `index` is the place among the column's other cards.
    function moveCard(ticket: Ticket, column: BoardColumn, statusId: string, index: number) {
        const rest = cards(column).filter((card) => card.id !== ticket.id)
        const place = placeIn(column, rest, statusId, index)
        // The card below the drop, when it is in the status the card takes: the server
        // places the card above it and makes room if it has to. `position` is the local guess.
        const before_id = place.index < place.end ? rest[place.index].id : null
        const position = positionAt(rest.slice(place.start, place.end), place.index - place.start)
        const moved = updateTicket(ticket.id, { status_id: statusId, position, before_id })
        say(`Dropped in ${column.name}, position ${place.index + 1} of ${rest.length + 1}.`)
        return moved
    }

    // The card menu (LAM-184): the same move as a drop, chosen instead of dragged.
    function menuMove(ticket: Ticket, column: BoardColumn, index?: number) {
        const statusId = statusFor(column, ticket)
        if (!statusId) return
        void moveCard(ticket, column, statusId, index ?? cards(column).filter((card) => card.id !== ticket.id).length).then(() =>
            requestAnimationFrame(() =>
                root?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(ticket.id)}"] .board__card-menu`)?.focus(),
            ),
        )
    }

    function cancel() {
        if (!lift()) return
        setLift(null)
        say('Move cancelled.')
    }

    function overColumn(event: DragEvent, column: BoardColumn) {
        const now = lift()
        if (!now || !accepts(column)) return
        event.preventDefault()
        const list = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
        const cardEls = [...(list?.querySelectorAll<HTMLElement>('[data-card-id]') ?? [])].filter(
            (el) => el.dataset.cardId !== now.ticketId,
        )
        const index = dropIndex(cardEls.map((el) => el.getBoundingClientRect()), event.clientY)
        steer({ columnId: column.id, index })
    }

    function onCardKey(event: KeyboardEvent, ticket: Ticket) {
        // Keys meant for the link inside the card are not the card's.
        if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return
        const l = lift()
        if (!l || l.ticketId !== ticket.id) {
            if (event.key === ' ') {
                event.preventDefault()
                lifted(ticket, 'keyboard')
                say(`Picked up ${ticket.title || 'Untitled'}. Arrow keys move it, Space drops it, Escape cancels.`)
            } else if (event.key === 'Enter') {
                event.preventDefault()
                if (event.currentTarget instanceof HTMLElement) event.currentTarget.querySelector('a')?.click()
            }
            return
        }
        const column = columns().find((candidate) => candidate.id === l.columnId)
        if (!column) return
        let now: Lift | null = l
        switch (event.key) {
            case 'ArrowUp':
            case 'ArrowDown': {
                event.preventDefault()
                const index = Math.max(0, Math.min(l.index + (event.key === 'ArrowUp' ? -1 : 1), others(column).length))
                now = steer({ columnId: column.id, index })
                break
            }
            case 'ArrowLeft':
            case 'ArrowRight': {
                event.preventDefault()
                const open = shown().filter(accepts)
                const at = open.findIndex((candidate) => candidate.id === column.id)
                const next = open[at + (event.key === 'ArrowLeft' ? -1 : 1)]
                if (next) now = steer({ columnId: next.id, index: Math.min(l.index, others(next).length) })
                break
            }
            case ' ':
            case 'Enter':
                event.preventDefault()
                drop()
                return
            case 'Escape':
                event.preventDefault()
                cancel()
                return
            default:
                return
        }
        if (now) say(where(now))
    }

    // The column's cards with a gap where the lifted card would land. The lifted
    // card itself stays where it was, faded: removing the element a drag started
    // on ends the drag without its `dragend`.
    function entries(column: BoardColumn): Entry[] {
        const l = lift()
        const all = cards(column)
        if (!l || l.columnId !== column.id) return all.map((ticket) => ({ key: ticket.id, ticket }))
        const noop = all.findIndex((card) => card.id === l.ticketId) === l.index
        const list: Entry[] = []
        let seen = 0
        let slotted = noop
        for (const ticket of all) {
            const isLifted = ticket.id === l.ticketId
            if (!isLifted && !slotted && seen === l.index) {
                list.push({ key: 'slot', ticket: null })
                slotted = true
            }
            list.push({ key: ticket.id, ticket })
            if (!isLifted) seen += 1
        }
        if (!slotted) list.push({ key: 'slot', ticket: null })
        return list
    }

    return (
        <section class="board" ref={(el) => (root = el)}>
            {/* The title, the tabs and the List | Board switch are the page's header (ProjectFrame, LAM-201). */}
            <Show when={project()} keyed>
                {(found) => (
                    <>
                        <ViewHeader
                            current="board"
                            project={found}
                            boardId={props.board.id}
                            config={config()}
                            viewId={viewId()}
                            accountId={props.viewer.accountId}
                            onSaved={(saved) => navigate(`${location.pathname}?${boardSearch(config().filter, saved.id)}`, { replace: true })}
                            onRevert={(saved) => navigate(viewUrl(saved), { replace: true })}
                        />
                        <ListControls config={config()} onChange={setFilter} projects={[found]} viewer={props.viewer} filterOnly />
                    </>
                )}
            </Show>

            <Show when={head()?.state === 'failed' && head()} keyed>
                {(entry) => (
                    <p class="board__problem t-meta" role="alert">
                        A change to this board was not saved: {entry.error?.errors[0]?.message ?? 'the server refused it.'}{' '}
                        <button type="button" class="board__link" onClick={() => void discard(entry.id)}>
                            Undo this change
                        </button>
                    </p>
                )}
            </Show>

            <Show when={unplaced() > 0 || withoutStatus().length > 0}>
                <Banner
                    action={unmapped().length > 0 && columns().length > 0 && can('ticket:write') ? 'Map now' : undefined}
                    onAction={() => setMapping(true)}
                >
                    <Show when={unplaced() > 0}>
                        {unplaced()} {unplaced() === 1 ? 'ticket is' : 'tickets are'} not on this board: no column holds{' '}
                        {unplaced() === 1 ? 'its' : 'their'} status.{' '}
                    </Show>
                    <Show when={withoutStatus().length > 0}>
                        {withoutStatus().length} {withoutStatus().length === 1 ? 'ticket is' : 'tickets are'} not on this board because{' '}
                        {withoutStatus().length === 1 ? 'it has' : 'they have'} no status:{' '}
                        <For each={withoutStatus().slice(0, NAMED_WITHOUT_STATUS)} keyed={(ticket) => ticket.id}>
                            {(ticket, index) => (
                                <>
                                    {index() > 0 ? ', ' : ''}
                                    <a class="board__link" href={`/tickets/${ticket().id}`}>
                                        {[ticketIdentifier(ticket()), ticket().title || 'Untitled'].filter(Boolean).join(' ')}
                                    </a>
                                </>
                            )}
                        </For>
                        {/* A project imported through the API can have many: the banner stays short (LFW-126). */}
                        {withoutStatus().length > NAMED_WITHOUT_STATUS ? `, and ${withoutStatus().length - NAMED_WITHOUT_STATUS} more` : ''}
                        .
                    </Show>
                </Banner>
            </Show>

            <Show when={hidden().length > 0}>
                <p class="board__hidden t-meta">
                    Hidden columns:{' '}
                    <For each={hidden()} keyed={(column) => column.id}>
                        {(column) => (
                            <Button
                                variant="ghost"
                                size="sm"
                                disabledReason={denial('ticket:write', 'change this board')}
                                aria-label={`Show column ${column().name}`}
                                onClick={() => save(setVisible(props.board.columns, column().id, true))}
                            >
                                {`Show ${column().name}`}
                            </Button>
                        )}
                    </For>
                </p>
            </Show>

            <div class="board__columns" data-dragging={lift()?.by === 'mouse' ? 'true' : undefined}>
                <For each={shown()} keyed={(column) => column.id}>
                    {(column, index) => (
                        <section
                            class="board__column"
                            aria-label={column().name}
                            data-over={lift()?.columnId === column().id ? 'true' : undefined}
                            data-closed={accepts(column()) ? undefined : 'true'}
                            style={{ 'border-top-color': `var(--${hueFor(lookStatus(column(), statuses())?.color ?? '')})` }}
                            onDragOver={(event) => overColumn(event, column())}
                            onDrop={(event) => {
                                event.preventDefault()
                                if (lift()?.columnId === column().id) drop()
                            }}
                        >
                            <header class="board__column-header">
                                <h2 class="board__column-title">
                                    <StatusPill
                                        label={column().name}
                                        hue={hueFor(lookStatus(column(), statuses())?.color ?? '')}
                                        active={lookStatus(column(), statuses()) ? isStarted(lookStatus(column(), statuses())!) : false}
                                    />
                                    <span class="board__count t-meta">{cards(column()).length}</span>
                                </h2>
                                <ColumnMenu
                                    board={props.board}
                                    column={column()}
                                    first={index() === 0}
                                    last={index() === shown().length - 1}
                                    onEditStatuses={() => setEditingStatuses(true)}
                                />
                            </header>

                            <ul class="board__cards" aria-label={`${column().name} tickets`}>
                                <For each={entries(column())} keyed={(entry) => entry.key}>
                                    {(entry) => (
                                        <Show when={entry().ticket} fallback={<li class="board__slot" aria-hidden="true" />}>
                                            {(ticket) => (
                                                <Card
                                                    ticket={ticket()}
                                                    viewer={props.viewer}
                                                    github={github.of(ticket().id)}
                                                    showStatus={column().status_ids.length > 1}
                                                    column={column()}
                                                    destinations={shown().filter(accepts)}
                                                    siblings={cards(column())}
                                                    onMenuMove={(target, index) => menuMove(ticket(), target, index)}
                                                    lifted={lift()?.ticketId === ticket().id}
                                                    onDragStart={() => lifted(ticket(), 'mouse')}
                                                    onDragEnd={() => {
                                                        if (lift()?.by === 'mouse') setLift(null)
                                                    }}
                                                    onKey={(event) => onCardKey(event, ticket())}
                                                    onBlur={() =>
                                                        // Focus moves inside effects (a popover opening): read the lift untracked.
                                                        untrack(() => {
                                                            if (lift()?.ticketId === ticket().id && lift()?.by === 'keyboard') cancel()
                                                        })
                                                    }
                                                />
                                            )}
                                        </Show>
                                    )}
                                </For>
                            </ul>
                            <Show when={!accepts(column())}>
                                <p class="board__empty t-meta">No status in this column yet. Add one from the column menu.</p>
                            </Show>
                        </section>
                    )}
                </For>
            </div>

            <p class="visually-hidden" role="status" aria-live="assertive">
                {said()}
            </p>

            <Show when={mapping() && unmapped().length > 0}>
                <MapStatuses
                    board={props.board}
                    unmapped={unmapped()}
                    statuses={statuses()}
                    onClose={() => setMapping(false)}
                />
            </Show>

            <Show when={editingStatuses() && project()} keyed>
                {(found) => (
                    <Modal title="Statuses" confirm="Done" cancel="Close" onConfirm={() => setEditingStatuses(false)} onCancel={() => setEditingStatuses(false)}>
                        <StatusEditor teamId={found.team_id} />
                    </Modal>
                )}
            </Show>
        </section>
    )
}

type CardProps = {
    ticket: Ticket
    viewer: Viewer
    /** The column holds several statuses: say which one this card is in. */
    showStatus: boolean
    lifted: boolean
    /** Its pull request and CI, when GitHub has any. */
    github: Summary | undefined
    /** The column the card is in, the columns that take cards, and this column's cards in order. */
    column: BoardColumn
    destinations: BoardColumn[]
    siblings: Ticket[]
    /** Move to `column` at `index` among its other cards (the end of it, or one step up or down). */
    onMenuMove: (column: BoardColumn, index?: number) => void
    onDragStart: () => void
    onDragEnd: () => void
    onKey: (event: KeyboardEvent) => void
    onBlur: () => void
}

function Card(props: CardProps) {
    const id = () => props.ticket.id
    // A parked conflict or archive is decided on the ticket's page first.
    const locked = () => ticketHead(id())?.state === 'conflict' || archiveOnHold(id()) || !can('ticket:write')
    const status = () => sync.statuses.find((candidate) => candidate.id === props.ticket.status_id)
    const title = () => props.ticket.title || 'Untitled'
    const at = () => props.siblings.findIndex((card) => card.id === id())
    // Up and down stay among the cards of its own status, as a drag does.
    const canStep = (by: -1 | 1) => at() >= 0 && props.siblings[at() + by]?.status_id === props.ticket.status_id
    const reason = () =>
        denial('ticket:write', 'move tickets') ?? (locked() ? 'This ticket has a change waiting to be resolved on its page.' : undefined)
    const menu = (describedBy?: string) => (
        <Popover
            label={`Card actions for ${title()}`}
            role="menu"
            presentation="auto"
            trigger={(trigger) => (
                <button
                    type="button"
                    class="board__card-menu"
                    aria-label={`Card actions for ${title()}`}
                    aria-describedby={describedBy}
                    disabled={reason() !== undefined}
                    {...trigger}
                >
                    <Icon name="more" />
                </button>
            )}
        >
            <div class="board__card-actions">
                <p class="board__card-actions-head t-overline" aria-hidden="true">
                    Move to
                </p>
                <For each={props.destinations} keyed={(column) => column.id}>
                    {(column) => (
                        <button
                            type="button"
                            role="menuitem"
                            class="board__card-action"
                            aria-disabled={column().id === props.column.id ? 'true' : undefined}
                            aria-label={`Move to ${column().name}`}
                            onClick={() => column().id !== props.column.id && props.onMenuMove(column(), undefined)}
                        >
                            {column().name}
                            <Show when={column().id === props.column.id}>
                                <span class="t-meta"> (here)</span>
                            </Show>
                        </button>
                    )}
                </For>
                <hr class="board__card-actions-rule" />
                <button
                    type="button"
                    role="menuitem"
                    class="board__card-action"
                    aria-disabled={canStep(-1) ? undefined : 'true'}
                    onClick={() => canStep(-1) && props.onMenuMove(props.column, at() - 1)}
                >
                    Move up
                </button>
                <button
                    type="button"
                    role="menuitem"
                    class="board__card-action"
                    aria-disabled={canStep(1) ? undefined : 'true'}
                    onClick={() => canStep(1) && props.onMenuMove(props.column, at() + 1)}
                >
                    Move down
                </button>
            </div>
        </Popover>
    )
    return (
        <li
            class="board__card"
            data-card-id={id()}
            data-lifted={props.lifted ? 'true' : undefined}
            tabindex="0"
            draggable={locked() ? 'false' : 'true'}
            aria-roledescription="draggable ticket"
            aria-label={props.ticket.title || 'Untitled'}
            onDragStart={(event) => {
                if (locked()) {
                    event.preventDefault()
                    return
                }
                event.dataTransfer?.setData('text/plain', id())
                if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
                props.onDragStart()
            }}
            onDragEnd={() => props.onDragEnd()}
            onKeyDown={(event) => !locked() && props.onKey(event)}
            onFocusOut={() => props.onBlur()}
        >
            <TicketId ticket={props.ticket} class="board__card-id" />
            <a class="board__card-title t-cell" href={`/tickets/${id()}`} draggable="false">
                {title()}
            </a>
            <Show when={reason()} fallback={menu()}>
                {(why) => (
                    <Tooltip placement="above" text={why()}>
                        {(describedBy) => menu(describedBy)}
                    </Tooltip>
                )}
            </Show>
            <LabelChips ids={props.ticket.label_ids} max={3} />
            <span class="board__card-foot">
                <Show when={props.showStatus && status()}>
                    {(found) => <StatusPill label={found().name} hue={hueFor(found().color)} active={isStarted(found())} />}
                </Show>
                <CardStatus status={props.github} />
                <AssigneeMarker assigneeId={props.ticket.assignee_id} viewer={props.viewer} />
                <SyncMarker state={ticketSyncState(id())} archive={archiveOnHold(id())} />
            </span>
        </li>
    )
}

type ColumnMenuProps = {
    board: BoardRow
    column: BoardColumn
    first: boolean
    last: boolean
    onEditStatuses: () => void
}

// The column's settings, in a Popover (a bottom sheet on phones; the disclosure pattern, not a menu: it
// holds a text field and checkboxes). It renders in a portal so the column's
// scroll area cannot clip it. Every change is a new `columns` for the board,
// written through the sync engine.
function ColumnMenu(props: ColumnMenuProps) {
    const [draft, setDraft] = createSignal<string | null>(null)
    const name = () => draft() ?? props.column.name
    const tooLong = () => overMessage('Name', nameCount(name()))
    const statuses = () => statusesForProject(props.board.project_id)
    const save = (next: BoardColumn[] | null) => {
        if (next) void updateBoard(props.board.id, { columns: next })
    }

    function commit() {
        const text = draft()
        setDraft(null)
        if (text !== null && !overMessage('Name', nameCount(text))) save(renameColumn(props.board.columns, props.column.id, text))
    }

    return (
        <Popover
            label={`Column ${props.column.name}`}
            presentation="auto"
            trigger={(trigger) => (
                <button type="button" class="board__menu-button" aria-label={`Column options for ${props.column.name}`} {...trigger}>
                    <Icon name="more" />
                </button>
            )}
        >
            {(close) => (
                <div class="board__menu-panel">
                    <form
                        onSubmit={(event) => {
                            event.preventDefault()
                            commit()
                        }}
                    >
                        <Input
                            label={`Name of column ${props.column.name}`}
                            value={name()}
                            onInput={setDraft}
                            onBlur={commit}
                            error={tooLong()}
                        />
                    </form>
                    <div class="board__menu-row">
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={props.first}
                            disabledReason={denial('ticket:write', 'change this board')}
                            aria-label={`Move ${props.column.name} left`}
                            onClick={() => {
                                close()
                                save(moveColumn(props.board.columns, props.column.id, -1))
                            }}
                        >
                            <Icon name="chevron-left" size={16} />
                            Left
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={props.last}
                            disabledReason={denial('ticket:write', 'change this board')}
                            aria-label={`Move ${props.column.name} right`}
                            onClick={() => {
                                close()
                                save(moveColumn(props.board.columns, props.column.id, 1))
                            }}
                        >
                            Right
                            <Icon name="chevron-right" size={16} />
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            disabledReason={denial('ticket:write', 'change this board')}
                            aria-label={`Hide column ${props.column.name}`}
                            onClick={() => {
                                close()
                                save(setVisible(props.board.columns, props.column.id, false))
                            }}
                        >
                            Hide
                        </Button>
                    </div>
                    <p class="board__shows t-meta">
                        Shows: {shownNames(props.column, statuses()).join(', ') || 'no statuses'}
                    </p>
                    <fieldset class="board__statuses">
                        <legend class="t-meta">Statuses shown in this column. Tick another to move it here.</legend>
                        <For each={statuses()} keyed={(status) => status.id}>
                            {(status) => (
                                <label class="board__status t-body" for={`board-status-${props.column.id}-${status().id}`}>
                                    <Checkbox
                                        id={`board-status-${props.column.id}-${status().id}`}
                                        checked={props.column.status_ids.includes(status().id)}
                                        // Every status is in a column: it leaves this one by going to another.
                                        disabled={props.column.status_ids.includes(status().id)}
                                        onChange={(event) =>
                                            save(withStatusIn(props.board.columns, props.column.id, status().id, event.currentTarget.checked))
                                        }
                                    />
                                    {status().name}
                                    <Show
                                        when={
                                            !props.column.status_ids.includes(status().id) &&
                                            columnOfStatus(props.board, status().id)
                                        }
                                    >
                                        {(other) => <span class="t-meta"> (now in {other().name})</span>}
                                    </Show>
                                </label>
                            )}
                        </For>
                    </fieldset>
                    <Button
                        variant="ghost"
                        size="sm"
                        disabledReason={denial('team:write', 'edit statuses')}
                        onClick={() => {
                            close()
                            props.onEditStatuses()
                        }}
                    >
                        Edit statuses…
                    </Button>
                </div>
            )}
        </Popover>
    )
}
