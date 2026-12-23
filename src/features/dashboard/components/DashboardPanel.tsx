import { createSignal, For, Match, Show, Switch } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Icon, type IconName } from '@/components/ui/icons/Icon'
import type { Hue } from '@/components/ui/StatusPill'
import { COLOURS } from '@/features/tickets/statusLook'
import { milestonesForProject, statusesForProject, sync } from '@/sync'

import type { DashboardBoard } from '../board'
import {
    boxHue,
    faceOf,
    firstStatus,
    linkUrl,
    milestoneFor,
    nextHue,
    pinnable,
    progressFor,
    samePin,
    tallies,
    ticketsOfProject,
} from '../facts'
import { ICON_WORDS, KIND_ICONS, projectIcon } from '../icons'
import { COLUMNS, DEFAULT_ICON, fits, KIND_INFO, PIECE_KINDS, PROJECT_ICONS, ROWS, type Box, type Piece, type PieceKind, type Pin, type Shape } from '../layout'
import type { Panel } from './DashboardBox'
import { StatusMark } from './Pieces'
import { offerUndo } from './RemovedToast'

/*
┌─ dashboard ─────────────────────────────────────
│  the panel beside a project being changed: what to add, what a piece shows, colour and icon
├─ out ───────────────────────────────────────────
│      DashboardPanel    its five pages: projects · pieces · settings · newPin · look
*/
// A port of the Swift app's DashboardPanelView.swift. On a wide screen it floats over the
// side of the dashboard away from the box being changed; at phone width it is a sheet
// along the bottom that leaves the box above it usable (DashboardPage).

type PanelProps = {
    panel: Panel
    board: DashboardBoard
    /** The board's boxes, read reactively. */
    projects: () => readonly Box[]
    /** The boxes on screen, in order (a saved project may be gone from the account). */
    visible: string[]
    onPanel: (panel: Panel | null) => void
    /** Where the heading's id goes, so the panel can be named by it. */
    headingId: string
}

const pieceTitle = (box: Box | undefined, pieceId: string) => {
    const piece = box?.pieces.find((one) => one.id === pieceId)
    return piece && piece.kind in KIND_INFO ? KIND_INFO[piece.kind as PieceKind].question : ''
}

export function DashboardPanel(props: PanelProps) {
    const box = (id: string) => props.projects().find((one) => one.project_id === id)
    const projectName = (id: string) => sync.projects.find((project) => project.id === id)?.name ?? 'project'

    const title = () => {
        const panel = props.panel
        switch (panel.kind) {
            case 'projects':
                return 'Add a project'
            case 'pieces':
                return `Add to ${projectName(panel.projectId)}`
            case 'settings':
                return pieceTitle(box(panel.projectId), panel.pieceId)
            case 'newPin':
                return KIND_INFO.pin.question
            case 'look':
                return 'Color and icon'
        }
    }
    const back = () => (props.panel.kind === 'settings' || props.panel.kind === 'newPin' || props.panel.kind === 'look' ? props.panel.projectId : null)

    return (
        <div class="dash-panel__inner">
            <div class="dash-panel__heading">
                <Show when={back()}>
                    {(id) => (
                        <button type="button" class="dash-icon-button" title="Back to the pieces" aria-label="Back to the pieces" onClick={() => props.onPanel({ kind: 'pieces', projectId: id() })}>
                            <Icon name="chevron-left" size={18} />
                        </button>
                    )}
                </Show>
                <h2 class="dash-panel__title" id={props.headingId} tabindex="-1">
                    {title()}
                </h2>
                <Button size="sm" onClick={() => props.onPanel(null)} keyShortcuts="Escape">
                    Done
                </Button>
            </div>
            <Switch>
                <Match when={props.panel.kind === 'projects'}>
                    <Projects board={props.board} projects={props.projects} onPanel={props.onPanel} />
                </Match>
                <Match when={props.panel.kind === 'pieces' && props.panel.projectId}>
                    {(id) => <Pieces projectId={id()} board={props.board} projects={props.projects} visible={props.visible} onPanel={props.onPanel} />}
                </Match>
                <Match when={props.panel.kind === 'settings' && props.panel}>
                    {(panel) => {
                        const at = () => panel() as Extract<Panel, { kind: 'settings' }>
                        return <Settings projectId={at().projectId} pieceId={at().pieceId} board={props.board} projects={props.projects} />
                    }}
                </Match>
                <Match when={props.panel.kind === 'newPin' && props.panel.projectId}>
                    {(id) => (
                        <PinPicker
                            projectId={id()}
                            pick={(pin) => {
                                const made = props.board.addPiece({ kind: 'pin', pin }, id())
                                if (made) props.onPanel({ kind: 'settings', projectId: id(), pieceId: made })
                            }}
                        />
                    )}
                </Match>
                <Match when={props.panel.kind === 'look' && props.panel.projectId}>
                    {(id) => <LookPicker box={box(id())} set={(look) => props.board.setLook(id(), look)} />}
                </Match>
            </Switch>
        </div>
    )
}

// ── projects ────────────────────────────────────────────────────────────────

function Projects(props: { board: DashboardBoard; projects: () => readonly Box[]; onPanel: (panel: Panel | null) => void }) {
    const left = () => {
        const shown = new Set(props.projects().map((box) => box.project_id))
        return sync.projects.filter((project) => !shown.has(project.id)).toSorted((a, b) => a.name.localeCompare(b.name))
    }
    const team = (id: string) => sync.teams.find((one) => one.id === id)?.name ?? ''
    return (
        <div class="dash-panel__rows">
            <Show when={left().length === 0}>
                <p class="dash-panel__note">Every project is already here.</p>
            </Show>
            <For each={left()} keyed={(project) => project.id}>
                {(project) => (
                    <PanelRow
                        title={project().name}
                        detail={team(project().team_id)}
                        icon="project"
                        onClick={() => {
                            // Empty: its pieces are the person's to pick, in the panel that opens next.
                            const hue = nextHue(props.projects().map((box) => box.hue))
                            props.board.add({ project_id: project().id, hue, symbol: DEFAULT_ICON, pieces: [] })
                            props.onPanel({ kind: 'pieces', projectId: project().id })
                        }}
                    />
                )}
            </For>
        </div>
    )
}

// ── pieces ──────────────────────────────────────────────────────────────────

function Pieces(props: { projectId: string; board: DashboardBoard; projects: () => readonly Box[]; visible: string[]; onPanel: (panel: Panel | null) => void }) {
    const box = () => props.projects().find((one) => one.project_id === props.projectId)
    const held = () => box()?.pieces ?? []
    const hue = () => (box() ? boxHue(box()!) : 'slate')
    const index = () => props.visible.indexOf(props.projectId)

    function add(kind: PieceKind) {
        const id = props.projectId
        let content: Omit<Piece, 'id'>
        if (kind === 'pin') return props.onPanel({ kind: 'newPin', projectId: id })
        if (kind === 'count' || kind === 'list') {
            const status = firstStatus(statusesForProject(id), ticketsOfProject(id))
            content = status ? { kind, status_id: status } : { kind }
        } else {
            content = { kind }
        }
        const made = props.board.addPiece(content, id)
        if (made) props.onPanel({ kind: 'settings', projectId: id, pieceId: made })
    }

    function swap(by: number) {
        const at = index()
        if (at < 0 || at + by < 0 || at + by >= props.visible.length) return
        props.board.swapProjects(props.visible[at], props.visible[at + by])
    }

    function remove() {
        const at = props.projects().findIndex((one) => one.project_id === props.projectId)
        if (at < 0) return
        const removed = props.projects()[at]
        const name = sync.projects.find((project) => project.id === props.projectId)?.name ?? 'Project'
        props.onPanel(null)
        props.board.removeProject(props.projectId)
        offerUndo({ name, box: removed, at, board: props.board })
    }

    return (
        <>
            <div class="dash-panel__rows">
                <For each={PIECE_KINDS}>
                    {(kind) => (
                        <PanelRow
                            title={KIND_INFO[kind].title}
                            icon={KIND_ICONS[kind]}
                            tint={hue()}
                            shape={KIND_INFO[kind].shape}
                            disabled={!fits(kind, held())}
                            onClick={() => add(kind)}
                        />
                    )}
                </For>
                <Show when={!PIECE_KINDS.some((kind) => fits(kind, held()))}>
                    <p class="dash-panel__note">This box is full. Remove a piece to add another.</p>
                </Show>
            </div>
            <div class="dash-panel__foot">
                <button type="button" class="dash-text-button" onClick={() => props.onPanel({ kind: 'look', projectId: props.projectId })}>
                    <Icon name="palette" size={16} />
                    Color and icon…
                </button>
                <span class="dash-panel__spacer" />
                <button type="button" class="dash-icon-button" title="Move this project earlier" aria-label="Move this project earlier" disabled={index() <= 0} onClick={() => swap(-1)}>
                    <Icon name="arrow-left" size={18} />
                </button>
                <button
                    type="button"
                    class="dash-icon-button"
                    title="Move this project later"
                    aria-label="Move this project later"
                    disabled={index() < 0 || index() === props.visible.length - 1}
                    onClick={() => swap(1)}
                >
                    <Icon name="arrow-right" size={18} />
                </button>
                <button type="button" class="dash-icon-button" title="Remove this project from the dashboard" aria-label="Remove this project from the dashboard" onClick={remove}>
                    <Icon name="trash" size={18} />
                </button>
            </div>
        </>
    )
}

// ── one piece ───────────────────────────────────────────────────────────────

function Settings(props: { projectId: string; pieceId: string; board: DashboardBoard; projects: () => readonly Box[] }) {
    const box = () => props.projects().find((one) => one.project_id === props.projectId)
    const piece = () => box()?.pieces.find((one) => one.id === props.pieceId)
    const hue = () => (box() ? boxHue(box()!) : 'slate')
    const set = (content: Omit<Piece, 'id'>) => props.board.setPiece(props.pieceId, content)

    return (
        <Show when={piece()} fallback={<p class="dash-panel__note">This piece was removed.</p>}>
            {(found) => (
                <Switch>
                    <Match when={found().kind === 'count' || found().kind === 'list'}>
                        <Statuses
                            projectId={props.projectId}
                            chosen={found().status_id ?? null}
                            pick={(status) => set(status ? { kind: found().kind, status_id: status } : { kind: found().kind })}
                        />
                    </Match>
                    <Match when={found().kind === 'milestone' || found().kind === 'progress'}>
                        <Milestones
                            projectId={props.projectId}
                            chosen={found().milestone_id ?? null}
                            hue={hue()}
                            pick={(milestone) => set(milestone ? { kind: found().kind, milestone_id: milestone } : { kind: found().kind })}
                        />
                    </Match>
                    <Match when={found().kind === 'pin'}>
                        <PinPicker projectId={props.projectId} current={found().pin} pick={(pin) => set({ kind: 'pin', pin })} />
                    </Match>
                </Switch>
            )}
        </Show>
    )
}

function Statuses(props: { projectId: string; chosen: string | null; pick: (status: string | null) => void }) {
    const all = () => tallies(statusesForProject(props.projectId), ticketsOfProject(props.projectId))
    return (
        <div class="dash-panel__rows dash-panel__scroll" role="radiogroup" aria-label="Status">
            <For each={all()} keyed={(tally) => tally.statusId ?? 'none'}>
                {(tally) => (
                    <PanelRow
                        title={tally().name}
                        detail={String(tally().count)}
                        mark={{ hue: tally().hue, active: tally().active }}
                        selected={tally().statusId === props.chosen}
                        radio
                        onClick={() => props.pick(tally().statusId)}
                    />
                )}
            </For>
        </div>
    )
}

function Milestones(props: { projectId: string; chosen: string | null; hue: Hue; pick: (milestone: string | null) => void }) {
    const all = () => milestonesForProject(props.projectId).toSorted((a, b) => a.name.localeCompare(b.name))
    const current = () => milestoneFor(props.projectId, null)
    return (
        <Show when={all().length > 0} fallback={<p class="dash-panel__note">This project has no milestones yet.</p>}>
            <div class="dash-panel__rows dash-panel__scroll" role="radiogroup" aria-label="Milestone">
                <PanelRow
                    title="Current milestone"
                    detail={current()?.name ?? ''}
                    icon="milestone"
                    tint={props.hue}
                    selected={props.chosen === null}
                    radio
                    onClick={() => props.pick(null)}
                />
                <For each={all()} keyed={(milestone) => milestone.id}>
                    {(milestone) => {
                        const progress = () => progressFor(milestone())
                        return (
                            <PanelRow
                                title={milestone().name}
                                detail={progress().total === 0 ? 'Empty' : `${progress().done} of ${progress().total}`}
                                icon="milestone"
                                tint={props.hue}
                                selected={props.chosen !== null && milestoneFor(props.projectId, props.chosen)?.id === milestone().id}
                                radio
                                onClick={() => props.pick(milestone().id)}
                            />
                        )
                    }}
                </For>
            </div>
        </Show>
    )
}

// ── pins ────────────────────────────────────────────────────────────────────

const SHOWN = 40

/** Search a project's tickets, documents and plans, or paste a link. */
function PinPicker(props: { projectId: string; current?: Pin; pick: (pin: Pin) => void }) {
    const [query, setQuery] = createSignal('')
    const [linking, setLinking] = createSignal(false)
    const [address, setAddress] = createSignal('')
    const [name, setName] = createSignal('')

    const all = () =>
        pinnable(props.projectId)
            .map((pin) => ({ pin, face: faceOf(pin) }))
            .filter((row): row is { pin: Pin; face: NonNullable<ReturnType<typeof faceOf>> } => row.face !== null)
    const wanted = () => query().trim().toLocaleLowerCase()
    const found = () =>
        wanted() === ''
            ? all()
            : all().filter((row) => row.face.title.toLocaleLowerCase().includes(wanted()) || row.face.tag.toLocaleLowerCase().includes(wanted()))

    function startLink() {
        const current = props.current
        if (current?.type === 'link') {
            setName(current.title ?? '')
            setAddress(current.url ?? '')
        }
        setLinking(true)
    }

    function saveLink() {
        const url = linkUrl(address())
        if (!url) return
        props.pick({ type: 'link', url, ...(name().trim() ? { title: name().trim() } : {}) })
        setLinking(false)
    }

    return (
        <Show
            when={linking()}
            fallback={
                <div class="dash-panel__pin">
                    <Input label="Search this project" hideLabel placeholder="Search this project" icon="search" value={query()} onInput={setQuery} />
                    <div class="dash-panel__rows dash-panel__scroll dash-panel__scroll--pins">
                        <Show when={wanted() === ''}>
                            <PanelRow title="A link…" icon="arrow-up-right" selected={props.current?.type === 'link'} onClick={startLink} />
                        </Show>
                        <For each={found().slice(0, SHOWN)}>
                            {(row) => (
                                <PanelRow
                                    title={row.face.title}
                                    detail={row.face.tag}
                                    wholeDetail
                                    icon={row.face.icon}
                                    selected={samePin(row.pin, props.current)}
                                    onClick={() => props.pick(row.pin)}
                                />
                            )}
                        </For>
                        <Show when={found().length === 0}>
                            <p class="dash-panel__note">Nothing found</p>
                        </Show>
                        <Show when={found().length > SHOWN}>
                            <p class="dash-panel__note t-meta">Search to see the other {found().length - SHOWN}</p>
                        </Show>
                    </div>
                </div>
            }
        >
            <form
                class="dash-panel__link"
                onSubmit={(event) => {
                    event.preventDefault()
                    saveLink()
                }}
            >
                <Input label="Address" placeholder="https://" value={address()} onInput={setAddress} error={address().trim() !== '' && !linkUrl(address()) ? "That isn't a web address." : undefined} />
                <Input label="Name" value={name()} onInput={setName} />
                <div class="dash-panel__buttons">
                    <Button type="submit" disabled={!linkUrl(address())}>
                        Pin link
                    </Button>
                    <Button variant="secondary" onClick={() => setLinking(false)}>
                        Cancel
                    </Button>
                </div>
            </form>
        </Show>
    )
}

// ── colour and icon ─────────────────────────────────────────────────────────

function LookPicker(props: { box: Box | undefined; set: (look: { hue?: string; symbol?: string }) => void }) {
    const chosen = () => (props.box ? boxHue(props.box) : 'slate')
    return (
        <div class="dash-look">
            <div class="dash-look__hues" role="radiogroup" aria-label="Color">
                <For each={COLOURS}>
                    {(colour) => (
                        <button
                            type="button"
                            role="radio"
                            class="dash-look__hue"
                            aria-checked={colour.value === chosen() ? 'true' : 'false'}
                            aria-label={colour.label}
                            title={colour.label}
                            style={{ '--swatch': `var(--${colour.value})` }}
                            onClick={() => props.set({ hue: colour.value })}
                        />
                    )}
                </For>
            </div>
            <div class="dash-look__icons" role="radiogroup" aria-label="Icon">
                <For each={PROJECT_ICONS}>
                    {(symbol) => {
                        const on = () => props.box?.symbol === symbol
                        return (
                            <button
                                type="button"
                                role="radio"
                                class="dash-look__icon"
                                aria-checked={on() ? 'true' : 'false'}
                                aria-label={ICON_WORDS[symbol]}
                                title={ICON_WORDS[symbol]}
                                style={{ '--box-hue': `var(--${chosen()})`, '--box-fg': `var(--${chosen()}-fg)` }}
                                onClick={() => props.set({ symbol: symbol })}
                            >
                                <Icon name={projectIcon(symbol)} size={18} />
                            </button>
                        )
                    }}
                </For>
            </div>
        </div>
    )
}

// ── parts ───────────────────────────────────────────────────────────────────

type RowProps = {
    title: string
    detail?: string
    icon?: IconName
    tint?: Hue
    mark?: { hue: Hue; active: boolean }
    shape?: Shape
    selected?: boolean
    /** One of a set of choices: drawn the same, read out as a radio. */
    radio?: boolean
    disabled?: boolean
    /** The detail is an id or a kind: keep it whole and let the title give way. */
    wholeDetail?: boolean
    onClick: () => void
}

/** A choice in the panel. */
function PanelRow(props: RowProps) {
    return (
        <button
            type="button"
            class={`dash-row${props.selected ? ' dash-row--selected' : ''}${props.wholeDetail ? ' dash-row--whole' : ''}`}
            role={props.radio ? 'radio' : undefined}
            aria-checked={props.radio ? (props.selected ? 'true' : 'false') : undefined}
            aria-pressed={!props.radio && props.selected ? 'true' : undefined}
            disabled={props.disabled}
            style={{ '--row-tint': props.tint ? `var(--${props.tint}-fg)` : undefined }}
            onClick={() => props.onClick()}
        >
            <Show when={props.mark}>{(mark) => <StatusMark hue={mark().hue} active={mark().active} size={11} />}</Show>
            <Show when={props.icon}>{(icon) => <Icon name={icon()} size={16} class="dash-row__icon" />}</Show>
            <span class="dash-row__title">{props.title}</span>
            <Show when={props.detail}>
                <span class="dash-row__detail">{props.detail}</span>
            </Show>
            <Show when={props.shape}>{(shape) => <ShapeGlyph shape={shape()} />}</Show>
        </button>
    )
}

/** How much of a box a piece takes. */
function ShapeGlyph(props: { shape: Shape }) {
    const cells = () => {
        const out: boolean[] = []
        for (let row = 0; row < ROWS; row++) for (let column = 0; column < COLUMNS; column++) out.push(row < props.shape.rows && column < props.shape.columns)
        return out
    }
    return (
        <span class="dash-shape" role="img" aria-label={`Takes ${props.shape.columns * props.shape.rows} of ${COLUMNS * ROWS} places`}>
            <For each={cells()}>{(on) => <span class={`${on ? 'dash-shape__on' : ''}`} />}</For>
        </span>
    )
}

