import type { JSX } from '@solidjs/web'
import { createEffect, createMemo, createSignal, createUniqueId, For, Match, onSettled, Show, Switch, untrack } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Icon } from '@/components/ui/icons/Icon'
import { PageLayout } from '@/components/ui/PageLayout'
import { SkeletonBox } from '@/components/ui/Skeleton'
import { useNarrowScreen } from '@/components/ui/useNarrowScreen'
import { isLoading, loadFailed, needsSetup, rehydrate, sync } from '@/sync'

import { useBoard } from '../connect'
import { DashboardBox, panelProject, type Panel } from './DashboardBox'
import { DashboardPanel } from './DashboardPanel'
import '../dashboard.css'

/*
┌─ dashboard ─────────────────────────────────────
│  `/`: every project the person chose, from any of their teams, each in a box of the pieces they picked (LFW-2)
├─ out ───────────────────────────────────────────
│      Dashboard     the page body: the boxes, "Add a project", and the panel that changes them
│      columns(w)    how many boxes fit side by side
*/
// A port of the Swift app's DashboardScreen.swift. A new dashboard starts empty: only the
// person puts anything on it. The panel opens on the side away from the box being
// changed; at phone width the boxes stack in one column and the panel is a sheet along the
// bottom, which leaves the box above it usable (its tiles' own controls stay in reach).

const BOX_MIN = 300
const GAP = 16

/** How many boxes fit side by side in `width`. */
export function columns(width: number): number {
    return Math.max(1, Math.floor((width + GAP) / (BOX_MIN + GAP)))
}

type DashboardProps = {
    accountId: string
    /** The session is not known yet. */
    loading: boolean
    /** What shows when the account has a team but no project yet. */
    setup: () => JSX.Element
}

export function Dashboard(props: DashboardProps) {
    const busy = () => props.loading || isLoading()
    return (
        <PageLayout size="wide" title={<h1 class="t-page-title">Dashboard</h1>}>
            <section class="dash" aria-busy={busy() ? 'true' : undefined}>
                <Switch>
                    <Match when={busy()}>
                        <p class="visually-hidden" role="status">
                            Loading the dashboard
                        </p>
                        <div class="dash-boxes dash-boxes--loading" aria-hidden="true">
                            <SkeletonBox height="394px" shape="card" />
                            <SkeletonBox height="394px" shape="card" />
                        </div>
                    </Match>
                    <Match when={loadFailed()}>
                        <p class="t-body" role="alert">
                            Your projects could not be loaded. Check your connection and try again.
                        </p>
                        <div>
                            <Button variant="secondary" onClick={() => void rehydrate()}>
                                Try again
                            </Button>
                        </div>
                    </Match>
                    <Match when={needsSetup()}>{props.setup()}</Match>
                    <Match when={props.accountId}>{(id) => <Boxes accountId={id()} />}</Match>
                </Switch>
            </section>
        </PageLayout>
    )
}

function Boxes(props: { accountId: string }) {
    const { board, projects } = untrack(() => useBoard(props.accountId))
    const [panel, setPanel] = createSignal<Panel | null>(null)
    const [width, setWidth] = createSignal(0)
    const narrow = useNarrowScreen()
    const headingId = createUniqueId()
    let area: HTMLDivElement | undefined
    let sheet: HTMLDivElement | undefined

    onSettled(() => {
        if (!area || typeof ResizeObserver === 'undefined') return
        setWidth(area.clientWidth)
        const observer = new ResizeObserver(() => setWidth(area!.clientWidth))
        observer.observe(area)
        return () => observer.disconnect()
    })

    const count = () => (narrow() ? 1 : columns(width()))
    // A box whose project is gone from the account (deleted, or a team left) is kept, not shown.
    const shown = createMemo(() =>
        projects().flatMap((box) => {
            const project = sync.projects.find((one) => one.id === box.project_id)
            return project ? [{ box, project }] : []
        }),
    )
    const visible = () => shown().map((item) => item.box.project_id)

    // Taken off the dashboard from somewhere else while its panel was open.
    createEffect(
        () => {
            const id = panelProject(panel())
            return id !== null && !visible().includes(id)
        },
        (gone) => {
            if (gone) setPanel(null)
        },
    )

    // The panel opens on the side away from the box being changed.
    const leads = () => {
        const id = panelProject(panel())
        const index = id ? visible().indexOf(id) : visible().length
        const n = count()
        return index % n >= Math.floor((n + 1) / 2)
    }

    // Where focus goes back to when the panel closes: the control that opened it.
    let opener: HTMLElement | null = null
    function open(next: Panel | null) {
        const was = untrack(panel)
        if (!was && next) opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
        setPanel(next)
        if (was && !next) {
            const back = opener?.isConnected ? opener : null
            opener = null
            queueMicrotask(() => back?.focus())
        }
    }

    // Focus moves into the panel when it opens, and to its new page when that changes.
    createEffect(
        () => panel()?.kind ?? null,
        (kind) => {
            if (!kind) return
            queueMicrotask(() => sheet?.querySelector<HTMLElement>('h2')?.focus())
        },
    )

    // Escape closes it, wherever focus is; a field that used Escape itself keeps it.
    createEffect(
        () => panel() !== null,
        (opened) => {
            if (!opened) return
            const onKey = (event: KeyboardEvent) => {
                if (event.key !== 'Escape' || event.defaultPrevented) return
                event.preventDefault()
                open(null)
            }
            document.addEventListener('keydown', onKey)
            return () => document.removeEventListener('keydown', onKey)
        },
    )

    // On a phone the sheet covers the bottom of the screen: the box being changed is
    // brought up above it.
    createEffect(
        () => (narrow() ? panelProject(panel()) : null),
        (id) => {
            if (!id) return
            queueMicrotask(() => area?.querySelector(`[data-project="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
        },
    )

    return (
        <div
            ref={(el) => {
                area = el
            }}
            class={`dash-area${panel() && narrow() ? ' dash-area--sheet' : ''}`}
        >
            <div class="dash-boxes" style={{ 'grid-template-columns': `repeat(${count()}, minmax(0, 1fr))` }}>
                <For each={shown()} keyed={(item) => item.box.project_id}>
                    {(item) => <DashboardBox box={item().box} project={item().project} board={board} panel={panel()} onPanel={open} />}
                </For>
                <button
                    type="button"
                    class="dash-add"
                    aria-label="Add a project"
                    title="Add a project"
                    aria-expanded={panel()?.kind === 'projects' ? 'true' : 'false'}
                    onClick={() => open(panel()?.kind === 'projects' ? null : { kind: 'projects' })}
                >
                    <Icon name="plus" size={28} />
                    <Show when={shown().length === 0}>
                        <span class="dash-add__words">Add a project</span>
                    </Show>
                </button>
            </div>
            <Show when={panel()}>
                {(current) => (
                    <div
                        ref={(el) => {
                            sheet = el
                        }}
                        class={`dash-panel${narrow() ? ' dash-panel--sheet' : leads() ? ' dash-panel--start' : ' dash-panel--end'}`}
                        role="dialog"
                        aria-modal="false"
                        aria-labelledby={headingId}
                    >
                        <Show when={narrow()}>
                            <div class="sheet__grab" aria-hidden="true" />
                        </Show>
                        <DashboardPanel panel={current()} board={board} projects={projects} visible={visible()} onPanel={open} headingId={headingId} />
                    </div>
                )}
            </Show>
        </div>
    )
}
