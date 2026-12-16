import { useLocation, useNavigate } from '@solidjs/router'
import { createMemo, createSignal, For, Show } from 'solid-js'

import { denial } from '@/features/auth'
import { Button } from '@/components/ui/Button'
import { ListBar, ListBars, MetaChip } from '@/components/ui/ListBar'
import { PageActions, PageLayout } from '@/components/ui/PageLayout'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { session } from '@/features/auth'
import { prefill, scopeOf, scopeProjectsOf } from '@/features/context/pick'
import { ProjectPicker, type ProjectChoice } from '@/features/context/ProjectPicker'
import { addressWithPick, ALL_TEAMS } from '@/features/context/rules'
import { epicsForProject, isLoading, milestonesForProject, sprintsForProject, sync } from '@/sync'

import { doneStatusIds } from './ScopedTickets'
import { NewHierarchyDialog } from './NewHierarchyDialog'
import { formatDay, groupSprints, KINDS, localToday, progressOf, type Kind } from './kinds'
import { Icon } from '@/components/ui/icons/Icon'
import './hierarchy.css'
import '../tickets/components/tickets.css'

const itemsFor = (kind: Kind, projectId: string) =>
    kind === 'epic' ? epicsForProject(projectId) : kind === 'sprint' ? sprintsForProject(projectId) : milestonesForProject(projectId)

type Row = Item & { project_id: string; start_date?: string | null; end_date?: string | null }

// /epics, /sprints, /milestones: every one in view, to open or to make. In view is the
// address's team or project, else the remembered pick (LFW-3): one project's, a team's
// projects', or every team's. An empty list is a fact about the project, not a problem to fix.
export function HierarchyList(props: { kind: Kind }) {
    const info = () => KINDS[props.kind]
    const navigate = useNavigate()
    const location = useLocation()
    const [creating, setCreating] = createSignal(false)
    const busy = () => session.status === 'unknown' || isLoading()
    const title = () => info().plural[0].toUpperCase() + info().plural.slice(1)
    const scope = createMemo(() => scopeOf(location.pathname, location.search))
    const projects = createMemo(() => scopeProjectsOf(scope()))
    const items = createMemo<Row[]>(() => projects().flatMap((project) => itemsFor(props.kind, project.id) as Row[]))
    // Several projects: each row says whose it is (and, across teams, which team).
    const several = () => projects().length > 1
    const whose = (projectId: string) => {
        const project = sync.projects.find((candidate) => candidate.id === projectId)
        if (!project) return undefined
        const team = scope().team === ALL_TEAMS ? sync.teams.find((candidate) => candidate.id === project.team_id)?.name : undefined
        return team ? `${team} › ${project.name}` : project.name
    }
    const scopeName = () =>
        sync.projects.find((project) => project.id === scope().project)?.name ??
        (projects().length === 1 ? projects()[0].name : undefined) ??
        sync.teams.find((team) => team.id === scope().team)?.name ??
        'any team'
    // Changing the page's own filter rewrites the address; that is not a place to go back to.
    const choose = (choice: ProjectChoice) =>
        navigate(`${location.pathname}${addressWithPick(location.search, { team: choice.team, project: choice.project })}`, { replace: true })
    const start = () => prefill(scope())

    return (
        <PageLayout title={<h1 class="t-screen-title">{title()}</h1>}>
          <section class="tickets" aria-busy={busy() ? 'true' : undefined}>
            <Show when={!busy() && sync.projects.length > 1}>
                <div class="tickets__toolbar">
                    <div class="tickets__picker">
                        <ProjectPicker
                            label="Project"
                            value={{ team: scope().team, project: scope().project }}
                            onChange={choose}
                            allow={{ allTeams: true, wholeTeam: true }}
                        />
                    </div>
                </div>
            </Show>
            <PageActions>
                <Button disabled={busy() || sync.projects.length === 0} disabledReason={denial('ticket:write', 'create this')} onClick={() => setCreating(true)}>
                    New {info().singular}
                </Button>
            </PageActions>
            <Show when={busy()}>
                <p class="visually-hidden" role="status">
                    Loading {info().plural}…
                </p>
            </Show>
            <Show when={!busy() && sync.projects.length > 0}>
                <Show
                    when={items().length > 0}
                    fallback={
                        <div class="tickets__empty">
                            <p class="t-section">No {info().plural} in {scopeName()} yet</p>
                            <p class="t-body">Tickets do not need one. Make one with “New {info().singular}” when you want to group work.</p>
                        </div>
                    }
                >
                    <Show
                        when={props.kind === 'sprint'}
                        fallback={<ItemList label={title()} kind={props.kind} items={items()} whose={several() ? whose : undefined} />}
                    >
                        <SprintGroupsView items={items()} whose={several() ? whose : undefined} />
                    </Show>
                </Show>
                <Show when={creating()}>
                    <NewHierarchyDialog
                        kind={props.kind}
                        projectId={start().project}
                        teamId={start().team}
                        onCreated={(row) => navigate(`${info().path}/${row.id}`)}
                        onClose={() => setCreating(false)}
                    />
                </Show>
            </Show>
          </section>
        </PageLayout>
    )
}

type Item = { id: string; name: string }

function ItemList(props: { label: string; kind: Kind; items: Row[]; whose?: (projectId: string) => string | undefined }) {
    return (
        <ListBars label={props.label}>
            <For each={props.items} keyed={(item) => item.id}>
                {(item) => (
                    <ListBar
                        href={`${KINDS[props.kind].path}/${item().id}`}
                        title={item().name}
                        meta={
                            <>
                                <Show when={props.whose?.(item().project_id)}>{(name) => <MetaChip>{name()}</MetaChip>}</Show>
                                <Summary kind={props.kind} id={item().id} projectId={item().project_id} row={item()} />
                            </>
                        }
                        below={<ProgressRow kind={props.kind} id={item().id} projectId={item().project_id} row={item()} />}
                    />
                )}
            </For>
        </ListBars>
    )
}

const PAST_KEY = 'lf-sprints-past-open'
const readPastOpen = () => {
    try {
        return localStorage.getItem(PAST_KEY) === '1'
    } catch {
        return false
    }
}
const writePastOpen = (open: boolean) => {
    try {
        localStorage.setItem(PAST_KEY, open ? '1' : '0')
    } catch {
        // Not remembered: the group still works.
    }
}

// Sprints by date: Current, Upcoming, No dates, and Past, which is collapsed to
// a count by default (collapsed, never hidden) and remembered per device.
function SprintGroupsView(props: { items: Row[]; whose?: (projectId: string) => string | undefined }) {
    const groups = () => groupSprints(props.items, localToday())
    const [pastOpen, setPastOpen] = createSignal(readPastOpen())
    const toggle = () => {
        const next = !pastOpen()
        setPastOpen(next)
        writePastOpen(next)
    }
    const plain = [
        ['Current', () => groups().current],
        ['Upcoming', () => groups().upcoming],
        ['No dates', () => groups().undated],
    ] as const
    return (
        <>
            <For each={plain}>
                {([heading, rows]) => (
                    <Show when={rows().length > 0}>
                        <section class="hierarchy__group" aria-labelledby={`sprints-${heading}`}>
                            <h2 class="t-section" id={`sprints-${heading}`}>
                                {heading}
                            </h2>
                            <ItemList label={heading} kind="sprint" items={rows()} whose={props.whose} />
                        </section>
                    </Show>
                )}
            </For>
            <Show when={groups().past.length > 0}>
                <section class="hierarchy__group">
                    <h2 class="t-section">
                        <button
                            type="button"
                            class="hierarchy__group-toggle"
                            aria-expanded={pastOpen() ? 'true' : 'false'}
                            aria-controls="sprints-past"
                            onClick={toggle}
                        >
                            <Icon name={pastOpen() ? 'caret-down' : 'caret-right'} size={16} /> Past ({groups().past.length})
                        </button>
                    </h2>
                    <div id="sprints-past">
                        <Show when={pastOpen()}>
                            <ItemList label="Past" kind="sprint" items={groups().past} whose={props.whose} />
                        </Show>
                    </div>
                </section>
            </Show>
        </>
    )
}

type SummaryProps = { kind: Kind; id: string; projectId: string; row: object }

// How far along one epic, sprint or milestone is: its tickets, and how many are in a done status.
function progressFor(props: SummaryProps) {
    const tickets = () =>
        sync.tickets.filter(
            (ticket) =>
                ticket.project_id === props.projectId &&
                (props.kind === 'epic'
                    ? ticket.epic_id === props.id
                    : props.kind === 'milestone'
                      ? ticket.milestone_id === props.id
                      : ticket.sprint_ids.includes(props.id)),
        )
    return () => progressOf(tickets(), doneStatusIds(props.projectId))
}

const ticketsDone = (progress: { done: number; total: number }) =>
    `${progress.done} of ${progress.total} ${progress.total === 1 ? 'ticket' : 'tickets'} done`

// The facts beside the title, as chips: dates and how many tickets are done.
function Summary(props: SummaryProps) {
    const row = () => props.row as { start_date?: string | null; end_date?: string | null; target_date?: string | null }
    const progress = progressFor(props)
    return (
        <>
            <Show when={props.kind === 'sprint' && (row().start_date || row().end_date)}>
                <MetaChip>
                    {formatDay(row().start_date ?? null) || '…'} – {formatDay(row().end_date ?? null) || '…'}
                </MetaChip>
            </Show>
            <Show when={props.kind === 'milestone' && row().target_date}>
                <MetaChip>Target {formatDay(row().target_date ?? null)}</MetaChip>
            </Show>
            <MetaChip>{progress().total === 0 ? 'No tickets' : ticketsDone(progress())}</MetaChip>
        </>
    )
}

function ProgressRow(props: SummaryProps) {
    const progress = progressFor(props)
    return (
        <ProgressBar
            done={progress().done}
            total={progress().total}
            label={`Progress of ${(props.row as { name?: string }).name ?? props.kind}`}
            valueText={ticketsDone(progress())}
        />
    )
}
