import { createEffect, createSignal, For, Show } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import '@/components/ui/PendingIndicator.css'
import { pendingSummary, retryNow, unsyncedCount } from '@/sync'

import { pendingItems } from './PendingChanges'
import { changes } from './plural'

type LogoutConfirmProps = {
    /** How many changes have not reached the server. */
    unsynced: number
    onConfirm: () => void
    onCancel: () => void
}

/** Under the listed tickets: what the list does not name (documents, comments, …).
 *  Null when the list names them all, or names none (the sentence above says how many). */
export function othersLine(listed: number, total: number): string | null {
    const rest = total - listed
    if (rest <= 0 || listed === 0) return null
    return `And ${rest} other ${rest === 1 ? 'change' : 'changes'}.`
}

// How long Try again now waits for everything to reach the server before it says
// it is still not synced.
const TRY_MS = 15_000
const EVERY_MS = 250

// Signing out empties the local database, so changes that never reached the
// server go with it. The confirmation says so in those words, lists what is
// waiting (the side nav's pending list), and offers to send it now (LKIT-41):
// once everything is on the server the warning closes, as there is nothing left
// to lose. The safe answer (Stay signed in) is the one focus starts on.
export function LogoutConfirm(props: LogoutConfirmProps) {
    const items = () => {
        const summary = pendingSummary()
        return summary ? pendingItems(summary) : []
    }
    const [trying, setTrying] = createSignal(false)
    const [stillWaiting, setStillWaiting] = createSignal(false)

    // Synced meanwhile (by the button or on its own): nothing is at risk any more.
    createEffect(
        () => props.unsynced,
        (count) => {
            if (count === 0) props.onCancel()
        },
    )

    async function tryAgain() {
        setTrying(true)
        setStillWaiting(false)
        retryNow()
        for (const started = Date.now(); unsyncedCount() > 0 && Date.now() - started < TRY_MS; ) {
            await new Promise((resolve) => setTimeout(resolve, EVERY_MS))
        }
        setTrying(false)
        setStillWaiting(unsyncedCount() > 0)
    }

    return (
        <Modal
            title="Sign out?"
            consequence={`You have ${changes(props.unsynced)} that ${props.unsynced === 1 ? "hasn't" : "haven't"} synced. Signing out will discard ${props.unsynced === 1 ? 'it' : 'them'}.`}
            confirm="Sign out and discard"
            cancel="Stay signed in"
            destructive
            onConfirm={props.onConfirm}
            onCancel={props.onCancel}
        >
            <Show when={items().length > 0}>
                <ul class="pending__list" aria-label="Changes not synced yet">
                    <For each={items()}>
                        {(item) => (
                            <li class="pending__item">
                                <span class="pending__name t-cell">{item.label}</span>
                                <span class="pending__detail t-meta">{item.detail}</span>
                            </li>
                        )}
                    </For>
                </ul>
            </Show>
            <Show when={othersLine(items().length, props.unsynced)}>{(line) => <p class="t-meta">{line()}</p>}</Show>
            <div>
                <Button variant="secondary" disabled={trying()} onClick={() => void tryAgain()}>
                    {trying() ? 'Trying…' : 'Try again now'}
                </Button>
            </div>
            <p class="t-meta" role="status">
                {stillWaiting() ? 'Still not synced. Check the connection, then try again.' : 'Sends them now, without waiting for the next try.'}
            </p>
        </Modal>
    )
}
