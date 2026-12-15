import { For, Match, Show, Switch } from 'solid-js'

import type { Hue } from '@/components/ui/StatusPill'
import { Icon } from '@/components/ui/icons/Icon'
import { revealFolder } from '@/features/documents/components/FolderTree'
import { folderById, identifierOf, sync } from '@/sync'

import {
    dayWords,
    faceOf,
    leftWords,
    milestoneFor,
    pinRoute,
    progressFor,
    tallyOf,
    ticketsIn,
    ticketsOfProject,
    type Tally,
} from '../facts'
import type { Piece, Pin } from '../layout'

/*
┌─ dashboard ─────────────────────────────────────
│  the five pieces as they look on the dashboard, each read from the store
├─ out ───────────────────────────────────────────
│      PieceView    one piece: count · list · milestone · progress · pin, or what is gone
│      StatusMark   a status's dot (filled once work has begun) or ring
*/
// A port of the Swift app's DashboardPieces.swift. Every size is fixed: a piece is always
// the same share of its box, so its words end in "…", never push. Hairline tiles, no
// shadows; a filled tile takes its colour at 20% over the raised surface. A click opens
// the thing it shows.

// Styles and classes are written out in place, never computed by a call: the pinned
// compiler (rc.8) wraps any other dynamic `class`/`style` in `readShallow`, which the
// pinned runtime (rc.7) does not export (see Avatar.tsx).

const tickets = (count: number) => `${count} ${count === 1 ? 'ticket' : 'tickets'}`

export function StatusMark(props: { hue: Hue; active: boolean; size?: number }) {
    return (
        <span
            class="dash-status-mark"
            aria-hidden="true"
            style={{
                width: `${props.size ?? 9}px`,
                height: `${props.size ?? 9}px`,
                background: props.active ? `var(--${props.hue}-fg)` : 'transparent',
                border: props.active ? 'none' : `1.5px solid var(--${props.hue}-fg)`,
            }}
        />
    )
}

/** A piece with nothing to show: what it pointed at is gone, or there is none yet. */
function GonePiece(props: { words: string }) {
    return <div class="dash-gone">{props.words}</div>
}

/** How many tickets are in a status, on that status's colour. */
function CountPiece(props: { projectId: string; statusId: string | null | undefined }) {
    const tally = () => tallyOf(props.projectId, props.statusId)
    return (
        <Show when={tally()} fallback={<GonePiece words="Status deleted" />}>
            {(found) => (
                <a
                    class="dash-tile dash-tile--filled dash-count"
                    style={{ '--tile-fill': `var(--${found().hue})`, '--tile-fg': `var(--${found().hue}-fg)` }}
                    href={`/projects/${encodeURIComponent(props.projectId)}`}
                    title={`${found().name}: ${found().count}`}
                    aria-label={`${tickets(found().count)} in ${found().name}`}
                >
                    <span class="dash-count__number">{found().count}</span>
                    <span class="dash-count__name">{found().name}</span>
                </a>
            )}
        </Show>
    )
}

/** A status's first tickets, each its own item: its id and as much of its title as fits. */
function ListPiece(props: { projectId: string; statusId: string | null | undefined }) {
    const tally = () => tallyOf(props.projectId, props.statusId)
    const shown = (found: Tally) => ticketsIn(ticketsOfProject(props.projectId), found.statusId).slice(0, 3)
    return (
        <Show when={tally()} fallback={<GonePiece words="Status deleted" />}>
            {(found) => (
                <div class="dash-list">
                    <a
                        class="dash-list__head"
                        style={{ '--tile-fill': `var(--${found().hue})`, '--tile-fg': `var(--${found().hue}-fg)` }}
                        href={`/projects/${encodeURIComponent(props.projectId)}`}
                        aria-label={`${found().name}, ${tickets(found().count)}`}
                    >
                        <StatusMark hue={found().hue} active={found().active} />
                        <span class="dash-list__name">{found().name}</span>
                        <span class="dash-list__total">{found().count}</span>
                    </a>
                    <Show when={shown(found()).length > 0} fallback={<div class="dash-gone dash-list__empty">No tickets</div>}>
                        <For each={shown(found())} keyed={(ticket) => ticket.id}>
                            {(ticket) => {
                                const title = () => ticket().title.trim() || 'Untitled ticket'
                                const id = () => identifierOf(ticket(), sync.projects)
                                return (
                                    <a
                                        class="dash-tile dash-list__row"
                                        href={`/tickets/${encodeURIComponent(ticket().id)}`}
                                        title={title()}
                                        aria-label={[id(), title()].filter(Boolean).join(', ')}
                                    >
                                        <Show when={id()}>{(text) => <span class="dash-list__id">{text()}</span>}</Show>
                                        <span class="dash-list__title">{title()}</span>
                                    </a>
                                )
                            }}
                        </For>
                    </Show>
                </div>
            )}
        </Show>
    )
}

/** A milestone's name, how many of its tickets are left, and its date, on the project's colour. */
function MilestonePiece(props: { projectId: string; milestoneId: string | null | undefined; hue: Hue }) {
    const milestone = () => milestoneFor(props.projectId, props.milestoneId)
    return (
        <Show when={milestone()} fallback={<GonePiece words={props.milestoneId ? 'Milestone deleted' : 'No milestone yet'} />}>
            {(found) => {
                const name = () => found().name.trim() || 'Untitled milestone'
                const progress = () => progressFor(found())
                return (
                    <a
                        class="dash-tile dash-tile--filled dash-milestone"
                        style={{ '--tile-fill': `var(--${props.hue})`, '--tile-fg': `var(--${props.hue}-fg)` }}
                        href={`/milestones/${encodeURIComponent(found().id)}`}
                        title={name()}
                        aria-label={`${name()}, ${leftWords(progress())}, ${dayWords(found())}`}
                    >
                        <span class="dash-milestone__name">
                            <Icon name="milestone" size={14} class="dash-milestone__flag" />
                            <span>{name()}</span>
                        </span>
                        <span class="dash-milestone__foot">
                            <span>{leftWords(progress())}</span>
                            <span>{dayWords(found())}</span>
                        </span>
                    </a>
                )
            }}
        </Show>
    )
}

/** How far the milestone is, as a thick bar. */
function ProgressPiece(props: { projectId: string; milestoneId: string | null | undefined; hue: Hue }) {
    const milestone = () => milestoneFor(props.projectId, props.milestoneId)
    return (
        <Show when={milestone()} fallback={<GonePiece words={props.milestoneId ? 'Milestone deleted' : 'No milestone yet'} />}>
            {(found) => {
                const name = () => found().name.trim() || 'Untitled milestone'
                const progress = () => progressFor(found())
                return (
                    <a
                        class="dash-tile dash-progress"
                        style={{ '--tile-fill': `var(--${props.hue})`, '--tile-fg': `var(--${props.hue}-fg)` }}
                        href={`/milestones/${encodeURIComponent(found().id)}`}
                        title={name()}
                        aria-label={`${name()}, ${progress().total === 0 ? 'no tickets yet' : `${progress().done} of ${tickets(progress().total)} done (${progress().percent}%)`}`}
                    >
                        <span class="dash-progress__top">
                            <span class="dash-progress__name">{name()}</span>
                            <span class="dash-progress__count">
                                {progress().done} of {progress().total}
                            </span>
                        </span>
                        <span class="dash-progress__bottom">
                            <span class="dash-progress__bar" aria-hidden="true">
                                <span style={{ width: `${progress().total === 0 ? 0 : (progress().done / progress().total) * 100}%` }} />
                            </span>
                            <span class="dash-progress__percent">{progress().percent}%</span>
                        </span>
                    </a>
                )
            }}
        </Show>
    )
}

/** One thing, one click away. */
function PinPiece(props: { pin: Pin; hue: Hue }) {
    const face = () => faceOf(props.pin)
    const href = () => {
        if (props.pin.type === 'link') return props.pin.url ?? '#'
        if (props.pin.type === 'folder') {
            const folder = folderById(props.pin.id ?? '')
            return folder ? `/projects/${encodeURIComponent(folder.project_id)}/documents` : '#'
        }
        return pinRoute(props.pin) ?? '#'
    }
    return (
        <Show when={face()} fallback={<GonePiece words="No longer here" />}>
            {(found) => (
                <a
                    class="dash-tile dash-pin"
                    style={{ '--tile-fill': `var(--${props.hue})`, '--tile-fg': `var(--${props.hue}-fg)` }}
                    href={href()}
                    target={props.pin.type === 'link' ? '_blank' : undefined}
                    rel={props.pin.type === 'link' ? 'noopener noreferrer' : undefined}
                    title={found().title}
                    aria-label={`${found().tag}, ${found().title}`}
                    onClick={() => {
                        // A folder is a place in its project's documents: opened, with what holds it.
                        if (props.pin.type === 'folder' && props.pin.id) revealFolder(props.pin.id)
                    }}
                >
                    <span class="dash-pin__top">
                        <Icon name={found().icon} size={16} class="dash-pin__icon" />
                        <span class="dash-pin__tag">{found().tag}</span>
                    </span>
                    <span class="dash-pin__title">{found().title}</span>
                </a>
            )}
        </Show>
    )
}

/** One piece, read from the store. */
export function PieceView(props: { piece: Piece; projectId: string; hue: Hue }) {
    return (
        <Switch>
            <Match when={props.piece.kind === 'count'}>
                <CountPiece projectId={props.projectId} statusId={props.piece.status_id} />
            </Match>
            <Match when={props.piece.kind === 'list'}>
                <ListPiece projectId={props.projectId} statusId={props.piece.status_id} />
            </Match>
            <Match when={props.piece.kind === 'milestone'}>
                <MilestonePiece projectId={props.projectId} milestoneId={props.piece.milestone_id} hue={props.hue} />
            </Match>
            <Match when={props.piece.kind === 'progress'}>
                <ProgressPiece projectId={props.projectId} milestoneId={props.piece.milestone_id} hue={props.hue} />
            </Match>
            <Match when={props.piece.kind === 'pin' && props.piece.pin}>
                {(pin) => <PinPiece pin={pin()} hue={props.hue} />}
            </Match>
        </Switch>
    )
}
