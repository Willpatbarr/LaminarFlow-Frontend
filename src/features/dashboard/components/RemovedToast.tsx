import { createEffect, createSignal, Show } from 'solid-js'

import { Toast } from '@/components/ui/Toast'
import { sync } from '@/sync'

import type { DashboardBoard } from '../board'
import type { Box } from '../layout'

// "Website Refresh is off the dashboard", with an Undo that puts the box back where it
// was, pieces and all. One at a time, like every undo toast here; no timer.

type Removed = { name: string; box: Box; at: number; board: DashboardBoard }

const [removed, setRemoved] = createSignal<Removed | null>(null)

export function offerUndo(what: Removed) {
    setRemoved(what)
}

export function clearRemovedUndo() {
    setRemoved(null)
}

export function DashboardRemovedToast() {
    // Another account's box must never be offered after signing out.
    createEffect(
        () => sync.active,
        (active) => {
            if (!active) clearRemovedUndo()
        },
    )
    return (
        <Show when={removed()}>
            {(what) => (
                <Toast
                    hue="slate"
                    mark="check"
                    role="status"
                    title={`${what().name} is off the dashboard`}
                    detail="The project and its tickets are unchanged."
                    action="Undo"
                    onAction={() => {
                        const { board, box, at } = what()
                        clearRemovedUndo()
                        board.restore(box, at)
                    }}
                    onDismiss={clearRemovedUndo}
                />
            )}
        </Show>
    )
}
