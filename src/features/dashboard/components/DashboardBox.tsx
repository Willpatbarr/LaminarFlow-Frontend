import { For, Show } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Icon } from '@/components/ui/icons/Icon'
import type { Project } from '@/sync'

import type { DashboardBoard } from '../board'
import { boxHue } from '../facts'
import { projectIcon } from '../icons'
import { KIND_INFO, known, place, shapesOf, type Box, type Piece, type PieceKind } from '../layout'
import { PieceView } from './Pieces'

/*
┌─ dashboard ─────────────────────────────────────
│  one project: a plain box with a thin border in its colour, its title in the same colour, and its pieces
├─ out ───────────────────────────────────────────
│      DashboardBox    the box, in its resting or its editing state
│      Panel           what the side panel is showing
*/
// A port of the Swift app's DashboardBox.swift. Only the border and the title take the
// project's colour; the background stays the page's. While its panel is open the box is
// being changed: the border is the accent, and each tile shows its own three controls
// (what it shows, move earlier, remove) in place of its link.

export type Panel =
    | { kind: 'projects' }
    | { kind: 'pieces'; projectId: string }
    | { kind: 'settings'; projectId: string; pieceId: string }
    | { kind: 'newPin'; projectId: string }
    | { kind: 'look'; projectId: string }

export const panelProject = (panel: Panel | null) => (panel && panel.kind !== 'projects' ? panel.projectId : null)

type BoxProps = {
    box: Box
    project: Project
    board: DashboardBoard
    panel: Panel | null
    onPanel: (panel: Panel | null) => void
}

export function DashboardBox(props: BoxProps) {
    const hue = () => boxHue(props.box)
    const editing = () => panelProject(props.panel) === props.box.project_id
    const chosen = () => (props.panel?.kind === 'settings' ? props.panel.pieceId : null)
    // Only what this version can draw is laid out; anything else is kept, not shown.
    const pieces = () => props.box.pieces.filter(known)
    const slots = () => place(shapesOf(props.box.pieces))
    const name = () => props.project.name

    return (
        <section
            class={`dash-box${editing() ? ' dash-box--editing' : ''}`}
            style={{ '--box-hue': `var(--${hue()})`, '--box-fg': `var(--${hue()}-fg)` }}
            aria-label={name()}
            data-project={props.box.project_id}
        >
            <header class="dash-box__head">
                <a class="dash-box__title" href={`/projects/${encodeURIComponent(props.project.id)}`} title={`Open ${name()}`}>
                    <Icon name={projectIcon(props.box.symbol)} size={18} class="dash-box__icon" />
                    <h2 class="dash-box__name">{name()}</h2>
                </a>
                <button
                    type="button"
                    class="dash-box__edit"
                    title={editing() ? 'Done' : 'Add or change pieces'}
                    aria-label={editing() ? `Done changing ${name()}` : `Add or change pieces in ${name()}`}
                    aria-expanded={editing() ? 'true' : 'false'}
                    onClick={() => props.onPanel(editing() ? null : { kind: 'pieces', projectId: props.box.project_id })}
                >
                    <Icon name={editing() ? 'check' : 'plus'} size={18} />
                </button>
            </header>
            <div class="dash-grid">
                <For each={pieces()} keyed={(piece) => piece.id}>
                    {(piece, index) => {
                        const slot = () => slots()[index()]
                        const shape = () => KIND_INFO[piece().kind as PieceKind].shape
                        return (
                            <Show when={slot()}>
                                {(at) => (
                                    <div
                                        class={`dash-cell${chosen() === piece().id ? ' dash-cell--chosen' : ''}`}
                                        data-kind={piece().kind}
                                        style={{
                                            'grid-column': `${at().column + 1} / span ${shape().columns}`,
                                            'grid-row': `${at().row + 1} / span ${shape().rows}`,
                                        }}
                                    >
                                        <div class="dash-cell__piece" inert={editing() ? true : undefined}>
                                            <PieceView piece={piece()} projectId={props.project.id} hue={hue()} />
                                        </div>
                                        <Show when={editing() && chosen() !== piece().id}>
                                            <PieceControls
                                                piece={piece()}
                                                first={pieces()[0]?.id === piece().id}
                                                onSettings={() =>
                                                    props.onPanel({ kind: 'settings', projectId: props.box.project_id, pieceId: piece().id })
                                                }
                                                onEarlier={() => props.board.movePieceEarlier(piece().id, props.box.project_id)}
                                                onRemove={() => props.board.removePiece(piece().id)}
                                            />
                                        </Show>
                                    </div>
                                )}
                            </Show>
                        )
                    }}
                </For>
                <Show when={pieces().length === 0 && !editing()}>
                    <div class="dash-grid__empty">
                        <Button variant="secondary" onClick={() => props.onPanel({ kind: 'pieces', projectId: props.box.project_id })}>
                            Add a piece
                        </Button>
                    </div>
                </Show>
            </div>
        </section>
    )
}

/** A piece as a control's name says it: "Remove the ticket count". */
const NOUNS: Record<PieceKind, string> = { count: 'ticket count', list: 'ticket list', milestone: 'milestone', progress: 'progress bar', pin: 'pin' }

function PieceControls(props: { piece: Piece; first: boolean; onSettings: () => void; onEarlier: () => void; onRemove: () => void }) {
    const noun = () => NOUNS[props.piece.kind as PieceKind]
    const title = () => KIND_INFO[props.piece.kind as PieceKind].title
    return (
        <div class="dash-cell__veil">
            <div class="dash-controls" role="group" aria-label={title()}>
                <button type="button" class="dash-controls__button" title="Choose what it shows" aria-label={`Choose what the ${noun()} shows`} onClick={() => props.onSettings()}>
                    <Icon name="slider" size={16} />
                </button>
                <button type="button" class="dash-controls__button" title="Move earlier" aria-label={`Move the ${noun()} earlier`} disabled={props.first} onClick={() => props.onEarlier()}>
                    <Icon name="chevron-left" size={16} />
                </button>
                <button type="button" class="dash-controls__button" title="Remove" aria-label={`Remove the ${noun()}`} onClick={() => props.onRemove()}>
                    <Icon name="close" size={16} />
                </button>
            </div>
        </div>
    )
}
