import { useLocation, useNavigate } from '@solidjs/router'
import { createEffect, createMemo, createSignal, For, Match, onCleanup, onSettled, Show, Switch } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { PageLayout } from '@/components/ui/PageLayout'
import { SkeletonBox, SkeletonLine, type SkeletonLength } from '@/components/ui/Skeleton'
import { StatusPill } from '@/components/ui/StatusPill'
import { Table, TableHeader } from '@/components/ui/Table'
import { scopeOf, scopeProjectsOf } from '@/features/context/pick'
import { ProjectPicker, type ProjectChoice } from '@/features/context/ProjectPicker'
import { addressWithPick, ALL_TEAMS, scopeTeams, type Pick } from '@/features/context/rules'
import {
    boardsForProject,
    isLoading,
    loadFailed,
    needsSetup,
    rehydrate,
    labelsForProject,
    statusesForProject,
    statusesForTeam,
    sync,
    ticketSyncState,
    type Project,
    type SavedView,
    type Status,
} from '@/sync'

import {
    FIELDS,
    fieldLabel,
    fromSearch,
    toSearch,
    visibleColumns,
    type FilterGroup,
    type ListViewConfig,
} from '../listView/config'
import { matches, sortTickets, type Lookups } from '../listView/evaluate'
import { freezeOrder, type Placed } from '../listView/freezeOrder'
import { buildGroups } from '../listView/group'
import { serverMatches } from '../listView/serverRun'
import { configOf, VIEW_PARAM, viewUrl } from '../savedViews/savedView'
import { hueFor, isStarted } from '../statusLook'
import { tickets as ticketCount } from '@/features/syncstatus/components/plural'
import { useScope, useShortcut } from '@/features/shortcuts/registry'
import type { Viewer } from '../viewer'
import { FirstRunSetup } from './FirstRunSetup'
import { ListHeaderActions } from './ListHeaderActions'
import { ListControls } from './ListControls'
import { TicketDetail } from './TicketDetail'
import { TicketRow } from './TicketRow'
import { ViewHeader } from './ViewHeader'
import { Icon } from '@/components/ui/icons/Icon'
import './tickets.css'

type TicketListProps = {
    viewer: Viewer
    /** Force the placeholder, whatever the store says. The route passes it while
     *  the session is still unknown; the store's own `isLoading()` covers the
     *  first hydration. */
    loading?: boolean
    /** The title's level. A page that already has its own h1 (the project page) passes 'h2'. */
    heading?: 'h1' | 'h2'
    /** Arriving from a ticket just archived: the button pressed went with its page, so
     *  the focus starts on this page's heading rather than nowhere (LFW-127). */
    focusHeading?: boolean
}

// "Tickets", at the level the page needs (one h1 per page). On its own page
// (h1) the title is the page header's, so this draws only the h2 a project page
// has under its own heading.
function ListTitle(props: { heading?: 'h1' | 'h2' }) {
    return (
        <Show when={props.heading === 'h2'}>
            <h2 class="t-screen-title">Tickets</h2>
        </Show>
    )
}

// Title · status · assignee · unsynced marker. The loading placeholder's
// columns; the list proper builds its own from the view's `columns`.
const COLUMNS = 'minmax(0, 1fr) 132px 72px 12px 64px'

// The chosen columns, then the unsynced marker and the room the row's buttons
// take. Shared by every group so the columns line up down the page.
const templateFor = (columns: string[]) => [...columns.map((field) => FIELDS[field].width), '12px', '64px'].join(' ')
const headersFor = (columns: string[]) => [...columns.map((field) => fieldLabel(field)), '', '']

// The tickets screen. Everything it shows is read from the local store; the
// only thing it ever asks the network for directly is nothing at all.
//
// While loading it draws its own placeholder in the list's own layout - the
// same heading and button, the same group header over the same table rows -
// because it is the only thing that knows where those sit. The page does not
// rearrange when the tickets arrive.
export function TicketList(props: TicketListProps) {
    let heading: HTMLHeadingElement | undefined
    onSettled(() => {
        if (props.focusHeading) heading?.focus()
    })
    return (
        <Show
            when={props.heading === 'h2'}
            fallback={
                <PageLayout
                    title={
                        <h1 ref={(el) => (heading = el)} class="t-screen-title tickets__heading" tabindex="-1">
                            Tickets
                        </h1>
                    }
                >
                    <TicketListBody {...props} />
                </PageLayout>
            }
        >
            <TicketListBody {...props} />
        </Show>
    )
}

function TicketListBody(props: TicketListProps) {
    const busy = () => props.loading || isLoading()
    return (
        <section class="tickets tickets--list" aria-busy={busy() ? 'true' : undefined}>
            <Switch>
                <Match when={busy()}>
                    <LoadingTickets heading={props.heading} />
                </Match>
                <Match when={loadFailed()}>
                    <ListTitle heading={props.heading} />
                    <p class="t-body" role="alert">
                        Your tickets could not be loaded. Check your connection and try again.
                    </p>
                    <div>
                        <Button variant="secondary" onClick={() => void rehydrate()}>
                            Try again
                        </Button>
                    </div>
                </Match>
                <Match when={needsSetup()}>
                    <FirstRunSetup viewer={props.viewer} />
                </Match>
                <Match when={sync.projects.length > 0 && sync.teams.length > 0}>
                    <ScopedTickets viewer={props.viewer} heading={props.heading} />
                </Match>
            </Switch>
        </section>
    )
}

// What the list shows (LFW-3): the address's team or project, else the remembered pick.
// A project, a team's projects, or every team's. Its own component so that the loading
// placeholder above needs no router.
function ScopedTickets(props: { viewer: Viewer; heading?: 'h1' | 'h2' }) {
    const location = useLocation()
    const scope = createMemo(() => scopeOf(location.pathname, location.search))
    const scopeKey = () => JSON.stringify(scope())
    return (
        // Keyed by scope: another team or project is a new list (its own frozen order, its
        // own server answer), as a new project always was.
        <Show when={scopeKey()} keyed>
            {(_key) => <ProjectTickets scope={scope()} viewer={props.viewer} heading={props.heading} />}
        </Show>
    )
}

// How much of the title column each placeholder row takes. Varied so the
// column does not read as one repeated bar.
const TITLE_WIDTHS: SkeletonLength[] = ['62%', '44%', '73%']

// The heading and the button stay: they are true before any data arrives. The
// button is disabled rather than hidden, so it does not appear a moment later,
// and there is no project to create a ticket in yet anyway.
function LoadingTickets(props: { heading?: 'h1' | 'h2' }) {
    return (
        <>
            <ListTitle heading={props.heading} />
            <ListHeaderActions loading />
            {/* The one announcement. It is visually hidden: sighted users have
                the placeholder itself. */}
            <p class="visually-hidden" role="status">
                Loading tickets…
            </p>
            <div class="tickets__group" aria-hidden="true">
                <div class="tickets__group-title">
                    <SkeletonBox shape="pill" width="88px" height="21px" />
                    <SkeletonLine width="2ch" height="11px" />
                </div>
                <Table columns={['Title', 'Status', 'Assignee', '', '']} template={COLUMNS}>
                    <For each={TITLE_WIDTHS}>{(width) => <TicketRow loading titleWidth={width} />}</For>
                </Table>
            </div>
        </>
    )
}

type ProjectTicketsProps = {
    /** The team (or All teams) and project the list shows. */
    scope: Pick
    viewer: Viewer
    heading?: 'h1' | 'h2'
}

function ProjectTickets(props: ProjectTicketsProps) {
    const navigate = useNavigate()
    const location = useLocation()
    // The projects in view: one, a team's, or all. `project` is set when it is exactly one
    // (the board, the folder of Edit statuses and Save view's project follow from it).
    const projects = createMemo(() => scopeProjectsOf(props.scope))
    const projectIds = createMemo(() => new Set(projects().map((project) => project.id)))
    const project = (): Project | undefined =>
        props.scope.project ? projects().find((candidate) => candidate.id === props.scope.project) : undefined
    // The one team in view, or null for several (All teams).
    const teamId = () => (props.scope.team && props.scope.team !== ALL_TEAMS ? props.scope.team : null)
    const teamsShown = createMemo(() => new Set(projects().map((candidate) => candidate.team_id)).size)
    // What the empty list is empty of: the project, the team's only project, else the team.
    const scopeName = () =>
        (project() ?? (projects().length === 1 ? projects()[0] : undefined))?.name ??
        sync.teams.find((team) => team.id === teamId())?.name ??
        'any team'
    // The side panel: `?ticket=<id>`. Plain data in the address, so a reload or
    // a shared link opens the same panel; the row's own href still goes to the
    // full page (open in a new tab, or with a modifier key).
    const openId = () => new URLSearchParams(location.search).get('ticket') || null
    // `view=<id>`: the saved view this list was opened from (LAM-118). Kept like
    // the panel is, so a change to the list does not forget where it came from.
    const viewId = () => new URLSearchParams(location.search).get(VIEW_PARAM) || null

    // The list's view lives in the same query string (filter, sort, group,
    // columns, collapsed - see listView/config.ts), so opening or closing the
    // panel must keep it, and changing the view must keep the panel.
    const view = createMemo(() => fromSearch(new URLSearchParams(location.search)))
    // The list's team and project ride in the address too (LFW-3); a view change keeps them.
    const context = () => {
        const params = new URLSearchParams(location.search)
        return { team: params.get('team'), project: params.get('project') }
    }
    const go = (params: URLSearchParams, replace: boolean) => {
        const { team, project: projectParam } = context()
        if (team && !params.has('team')) params.set('team', team)
        if (projectParam && !params.has('project')) params.set('project', projectParam)
        const query = params.toString()
        // The page the list is on: /tickets, or a project's own page, whose path is what
        // says which project a reload or a shared link shows (LFW-61).
        navigate(query ? `${location.pathname}?${query}` : location.pathname, { replace })
    }
    // The picker on the toolbar: another project, a whole team, or All teams. On a project's
    // own page, another project is that project's page; anything wider is the ticket list.
    // The list's view goes along either way; the open ticket does not.
    function choose(choice: ProjectChoice) {
        const params = new URLSearchParams(location.search)
        params.delete('ticket')
        if (props.heading === 'h2' && choice.project) {
            const query = params.toString()
            navigate(`/projects/${encodeURIComponent(choice.project)}${query ? `?${query}` : ''}`)
            return
        }
        navigate(`/tickets${addressWithPick(params.toString(), { team: choice.team, project: choice.project })}`, { replace: location.pathname === '/tickets' })
    }
    function showTicket(id: string | null) {
        const params = new URLSearchParams(location.search)
        if (id) params.set('ticket', id)
        else params.delete('ticket')
        go(params, false)
    }
    const closePanel = () => showTicket(null)
    // A view change is not a place to go back to, so it replaces the entry.
    function writeView(config: ListViewConfig, collapsed: string[]) {
        const params = toSearch(config, collapsed)
        const ticket = openId()
        if (ticket) params.set('ticket', ticket)
        const saved = viewId()
        if (saved) params.set(VIEW_PARAM, saved)
        go(params, true)
    }
    function belongTo(id: string) {
        const params = new URLSearchParams(location.search)
        params.set(VIEW_PARAM, id)
        go(params, true)
    }
    // Back to what the view saved. On the page of the project it was saved from, only the
    // query changes; anywhere else the view's own address says which team or project.
    function revertTo(saved: SavedView) {
        if (props.heading === 'h2' && saved.project_id === props.scope.project) writeView(configOf(saved), [])
        else navigate(viewUrl(saved), { replace: true })
    }
    const setConfig = (config: ListViewConfig) =>
        writeView(config, config.group === view().config.group ? view().collapsed : [])
    const toggleGroup = (key: string) => {
        const open = view().collapsed
        writeView(view().config, open.includes(key) ? open.filter((k) => k !== key) : [...open, key])
    }

    // Captured before the router's own click handling sees the link, so a plain
    // left click opens the panel instead of leaving the list.
    function openPanel(event: MouseEvent) {
        if (
            event.defaultPrevented ||
            event.button !== 0 ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey
        )
            return
        const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a.table__row') : null
        const id = /^\/tickets\/([^/?#]+)$/.exec(link?.getAttribute('href') ?? '')?.[1]
        if (!id) return
        event.preventDefault()
        showTicket(id)
    }

    // Every status the list can meet: one team's, or each shown team's (two teams' "In
    // progress" are two statuses).
    const statuses = createMemo<Status[]>(() => {
        const only = project()
        if (only) return statusesForProject(only.id)
        return scopeTeams(props.scope, sync.teams)
            .filter((team) => projects().some((candidate) => candidate.team_id === team.id))
            .flatMap((team) => statusesForTeam(team.id))
    })
    const statusesOf = (projectId: string) => (project() ? statuses() : statusesForProject(projectId))

    // Keys for this screen, declared in the shortcut registry (LAM-124): `J`
    // and `K` walk the rows (`C` is the shared ViewHeader's). The listener has already ruled out
    // fields, open dialogs and Ctrl/Cmd/Alt.
    useScope('list')
    useShortcut('list.next', () => stepRow(1))
    useShortcut('list.previous', () => stepRow(-1))

    let root: HTMLDivElement | undefined
    // Moves focus to the next (or previous) ticket row; from nowhere in the
    // list, to the first (or last). Enter on the row then opens it like a click.
    function stepRow(by: 1 | -1) {
        const rows = [...(root?.querySelectorAll<HTMLElement>('a.table__row') ?? [])]
        if (rows.length === 0) return
        const at = rows.findIndex((row) => row === document.activeElement)
        const next = at === -1 ? (by === 1 ? 0 : rows.length - 1) : Math.max(0, Math.min(at + by, rows.length - 1))
        rows[next].focus()
    }

    const lookups = createMemo<Lookups>(() => ({
        statuses: statuses(),
        epics: sync.epics.filter((row) => projectIds().has(row.project_id)),
        milestones: sync.milestones.filter((row) => projectIds().has(row.project_id)),
        sprints: sync.sprints.filter((row) => projectIds().has(row.project_id)),
        labels: [...new Map(projects().flatMap((candidate) => labelsForProject(candidate.id)).map((label) => [label.id, label])).values()],
    }))

    const projectTickets = createMemo(() => sync.tickets.filter((ticket) => projectIds().has(ticket.project_id)))
    const filter = () => view().config.filter

    // The filter is run twice. Locally first, over the rows this device holds,
    // so the list answers at once and offline. Then on the server
    // (POST /tickets/list); once it has answered, the list shows what the
    // server says for every ticket the server has seen. A ticket with unsent
    // changes keeps the local answer, because the server has not heard about
    // its new values. If the server cannot be asked, the local answer stands.
    // Asked again when the project's tickets change, so a live edit that makes
    // a ticket match (or stop matching) is not judged by a stale answer.
    const [answer, setAnswer] = createSignal<{
        ask: string
        ids: Set<string>
    } | null>(null)
    const asked = () => (filter() && projects().length > 0 ? JSON.stringify([projects().map((one) => one.id), filter()]) : null)
    createEffect(
        () => {
            const ask = asked()
            if (!ask) return null
            const rows = projectTickets()
            const latest = rows.reduce((newest, t) => (t.updated_at > newest ? t.updated_at : newest), '')
            return JSON.stringify([ask, rows.length, latest])
        },
        (key) => {
            if (!key) return
            const [ask] = JSON.parse(key) as [string]
            const [ids, group] = JSON.parse(ask) as [string[], FilterGroup]
            let current = true
            void serverMatches(ids, group).then((ids) => {
                if (current && ids) setAnswer({ ask, ids })
            })
            return () => {
                current = false
            }
        },
    )

    const sorted = createMemo(() => {
        const f = filter()
        const server = answer()?.ask === asked() ? answer()!.ids : null
        const rows = projectTickets().filter((ticket) => {
            const local = matches(ticket, f)
            if (!f || !server || ticketSyncState(ticket.id) !== 'synced') return local
            return server.has(ticket.id)
        })
        return sortTickets(rows, view().config.sort, lookups())
    })

    // The order stays put while the user is using the list (LAM-145). Using it
    // means the pointer is over the rows, or focus is in them. The freeze ends
    // when both are gone, and a sort, filter, grouping or project change ends it
    // at once: those are the user asking for a new order.
    const [pointerIn, setPointerIn] = createSignal(false)
    const [focusIn, setFocusIn] = createSignal(false)
    const frozen = () => pointerIn() || focusIn()
    const thaw = () => {
        setPointerIn(false)
        setFocusIn(false)
    }
    // A touch has no pointer to leave, so only the mouse and pen freeze by
    // position. Focus protects a touch user's tapped row.
    const pointerOver = (event: PointerEvent) => {
        if (event.pointerType !== 'touch') setPointerIn(true)
    }
    let rows: HTMLDivElement | undefined
    const focusWithin = () => !!rows && rows.contains(document.activeElement)
    // The signals above are set by events, and an event can be missed: the
    // pointer leaves the window, a focused row is removed, the tab is hidden.
    // While frozen, look at the real state every half second and let go when
    // neither holds, so the list cannot stay frozen.
    createEffect(frozen, (isFrozen) => {
        if (!isFrozen) return
        const timer = setInterval(() => {
            if (document.hidden || !rows) return thaw()
            const hovered = rows.matches(':hover')
            const focused = focusWithin()
            if (pointerIn() && !hovered) setPointerIn(false)
            if (focusIn() && !focused) setFocusIn(false)
        }, 500)
        return () => clearInterval(timer)
    })
    // The pointer leaving the window sends no pointerleave to the rows in every
    // browser: a mouseout with nowhere to go says it.
    const onWindowOut = (event: MouseEvent) => {
        if (event.relatedTarget === null) setPointerIn(false)
    }
    const onWindowBlur = () => setPointerIn(false)
    document.addEventListener('mouseout', onWindowOut)
    window.addEventListener('blur', onWindowBlur)
    onCleanup(() => {
        document.removeEventListener('mouseout', onWindowOut)
        window.removeEventListener('blur', onWindowBlur)
    })
    createEffect(
        () => JSON.stringify([props.scope, view().config]),
        () => thaw(),
    )

    // The last thing shown. Read when the list freezes, so it freezes on exactly
    // what the user was looking at.
    let lastShown: Placed[] = []
    const display = createMemo(() => {
        const result = freezeOrder(
            lastShown,
            sorted(),
            (id) => projectTickets().find((ticket) => ticket.id === id),
            frozen(),
        )
        lastShown = result.rows
        return result
    })
    const placedRows = () => display().rows
    const rowById = createMemo(() => new Map(placedRows().map((row) => [row.id, row])))
    const groups = createMemo(() => {
        return buildGroups(
            placedRows().map((row) => row.placed),
            view().config.group,
            lookups(),
            props.viewer.accountId,
            { all: sync.teams, shown: teamsShown() },
        )
    })
    const columns = createMemo(() => visibleColumns(view().config))
    const statusOf = (statusId: string | null) => statuses().find((status) => status.id === statusId) ?? null

    return (
        <div
            class="tickets__stack"
            ref={(el) => {
                root = el
                el.addEventListener('click', openPanel, true)
            }}
        >
            <div class="tickets__toolbar">
                <ListTitle heading={props.heading} />
                <Show when={sync.projects.length > 1}>
                    <div class="tickets__picker">
                        <ProjectPicker
                            label="Project"
                            value={{ team: props.scope.team, project: props.scope.project }}
                            onChange={choose}
                            allow={{ allTeams: true, wholeTeam: true }}
                        />
                    </div>
                </Show>
            </div>
            <ViewHeader
                current="list"
                project={project()}
                teamId={teamId()}
                boardId={project() ? boardsForProject(project()!.id)[0]?.id : undefined}
                config={view().config}
                viewId={viewId()}
                accountId={props.viewer.accountId}
                onSaved={(saved) => belongTo(saved.id)}
                onRevert={revertTo}
                onBeforeNew={thaw}
            />

            <Show
                when={projectTickets().length > 0}
                fallback={
                    <div class="tickets__empty">
                        <p class="t-section">No tickets in {scopeName()} yet</p>
                        <p class="t-body">Create the first one with “New ticket”.</p>
                    </div>
                }
            >
                <ListControls
                    config={view().config}
                    onChange={setConfig}
                    projects={projects()}
                    viewer={props.viewer}
                />
                <Show
                    when={groups().length > 0}
                    fallback={
                        <div class="tickets__empty">
                            <p class="t-section">No tickets match this filter</p>
                            <p class="t-body">Change or clear the filters to see more.</p>
                        </div>
                    }
                >
                    {/* Keyed by group: the group objects are rebuilt on every
                        change, and keying by reference would rebuild every row's
                        DOM with them. */}
                    <div
                        class="tickets__rows"
                        ref={(el) => {
                            rows = el
                        }}
                        onPointerEnter={pointerOver}
                        onPointerMove={pointerOver}
                        onPointerDown={pointerOver}
                        onPointerLeave={() => setPointerIn(false)}
                        onFocusIn={() => setFocusIn(true)}
                        onFocusOut={(event) => {
                            const to = event.relatedTarget
                            if (!(to instanceof Node && rows?.contains(to))) setFocusIn(false)
                        }}
                    >
                        <TableHeader columns={headersFor(columns())} template={templateFor(columns())} />
                        <For each={groups()} keyed={(group) => group.key}>
                            {(group) => (
                                <section class="tickets__group" aria-label={group().title}>
                                    <Show when={view().config.group !== undefined}>
                                        <h2 class="tickets__group-title">
                                            <button
                                                type="button"
                                                class="tickets__group-toggle"
                                                aria-expanded={
                                                    view().collapsed.includes(group().key) ? 'false' : 'true'
                                                }
                                                aria-label={`${group().title}, ${ticketCount(group().tickets.length)}`}
                                                onClick={() => toggleGroup(group().key)}
                                            >
                                                <span class="tickets__chevron" aria-hidden="true">
                                                    <Icon
                                                        name={
                                                            view().collapsed.includes(group().key)
                                                                ? 'caret-right'
                                                                : 'caret-down'
                                                        }
                                                        size={16}
                                                    />
                                                </span>
                                                <Show
                                                    when={view().config.group === 'status'}
                                                    fallback={<span class="t-body">{group().title}</span>}
                                                >
                                                    <Show
                                                        when={group().status}
                                                        fallback={<StatusPill label={group().title} hue="slate" />}
                                                    >
                                                        {(status) => (
                                                            <>
                                                                <StatusPill
                                                                    label={status().name}
                                                                    hue={hueFor(status().color)}
                                                                    active={isStarted(status())}
                                                                />
                                                                {/* Several teams: whose status this is, as two teams'
                                                                    "To Do" are two statuses (LFW-3). */}
                                                                <Show when={teamsShown() > 1}>
                                                                    <span class="tickets__group-team t-meta">
                                                                        {sync.teams.find((team) => team.id === status().team_id)?.name ?? 'Another team'}
                                                                    </span>
                                                                </Show>
                                                            </>
                                                        )}
                                                    </Show>
                                                </Show>
                                                <span class="tickets__count t-meta">{group().tickets.length}</span>
                                            </button>
                                        </h2>
                                    </Show>
                                    <Show when={!view().collapsed.includes(group().key)}>
                                        <Table
                                            columns={headersFor(columns())}
                                            template={templateFor(columns())}
                                            header={false}
                                        >
                                            <For each={group().tickets} keyed={(ticket) => ticket.id}>
                                                {(placed) => (
                                                    <Show when={rowById().get(placed().id)}>
                                                        {(row) => (
                                                            <TicketRow
                                                                ticket={row().ticket}
                                                                gone={row().gone}
                                                                status={statusOf(row().ticket.status_id)}
                                                                statuses={statusesOf(row().ticket.project_id)}
                                                                viewer={props.viewer}
                                                                columns={columns().filter((field) => field !== 'title')}
                                                            />
                                                        )}
                                                    </Show>
                                                )}
                                            </For>
                                        </Table>
                                    </Show>
                                </section>
                            )}
                        </For>
                        <Show when={display().held > 0}>
                            <p class="tickets__held t-meta" role="status">
                                {ticketCount(display().held)} new or changed —{' '}
                                <button type="button" class="tickets__held-button" onClick={thaw}>
                                    refresh order
                                </button>
                            </p>
                        </Show>
                    </div>
                </Show>
            </Show>

            <Show when={openId()}>
                {(id) => (
                    <aside
                        class="ticket-panel"
                        aria-label="Ticket"
                        onKeyDown={(event) => {
                            // Not from a field: Escape there belongs to the field.
                            const field =
                                event.target instanceof Element && event.target.closest('input, textarea, select')
                            if (event.key === 'Escape' && !event.defaultPrevented && !field) closePanel()
                        }}
                    >
                        <TicketDetail id={id()} viewer={props.viewer} onClose={closePanel} />
                    </aside>
                )}
            </Show>
        </div>
    )
}
