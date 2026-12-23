import { createEffect, createSignal, For, Show } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import '@/components/ui/PendingIndicator.css'
import { pendingSummary, retry, retryNow, sync, unsyncedCount } from '@/sync'

import { pendingItems } from './PendingChanges'
import { changes } from './plural'

type LogoutConfirmProps = {
    /** How many changes have not reached the server. */
    unsynced: number
    onConfirm: () => void
    onCancel: () => void
    /** Everything reached the server while it was open: it closes by itself. */
    onSynced: () => void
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

/** Why changes are still not on the server once Try again now is done. */
type StillWaiting = 'sign_in' | 'decision' | 'attention' | 'network'

const STILL_WAITING: Record<StillWaiting, string> = {
    sign_in: 'Still not synced: your session has ended. Sign in again to send them.',
    decision: 'Still not synced: some changes need a decision first. Open them from the pending list.',
    attention: "Still not synced: the server didn't accept some changes. Open them from the pending list.",
    network: 'Still not synced. Check the connection, then try again.',
}

function whyStillWaiting(): StillWaiting {
    if (sync.paused || sync.outbox.some((entry) => entry.state === 'unauthorized')) return 'sign_in'
    if (sync.outbox.some((entry) => entry.state === 'conflict')) return 'decision'
    if (sync.outbox.some((entry) => entry.state === 'failed')) return 'attention'
    return 'network'
}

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
    // The changes the list names: a ticket can have several queued.
    const listed = () => (pendingSummary()?.tickets ?? []).reduce((sum, ticket) => sum + ticket.changes, 0)
    const [trying, setTrying] = createSignal(false)
    const [stillWaiting, setStillWaiting] = createSignal<StillWaiting | null>(null)

    // Synced meanwhile (by the button or on its own): nothing is at risk any more.
    createEffect(
        () => props.unsynced,
        (count) => {
            if (count === 0) props.onSynced()
        },
    )

    // Sends what waits now, refused changes too (sent again, they may go through).
    // A collision is not sent again: "mine wins" is the person's decision to make,
    // in the pending list. Nothing is sent while the session has ended.
    async function tryAgain() {
        if (trying()) return
        setTrying(true)
        setStillWaiting(null)
        try {
            if (!sync.paused) {
                for (const entry of sync.outbox.filter((one) => one.state === 'failed')) await retry(entry.id)
                retryNow()
                const sending = () => !sync.paused && sync.outbox.some((entry) => entry.state === 'pending')
                for (const started = Date.now(); sending() && Date.now() - started < TRY_MS; ) {
                    await new Promise((resolve) => setTimeout(resolve, EVERY_MS))
                }
            }
        } catch {
            // Signed out meanwhile: the dialog is going away.
        } finally {
            setTrying(false)
        }
        if (unsyncedCount() > 0) setStillWaiting(whyStillWaiting())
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
            <Show when={othersLine(listed(), props.unsynced)}>{(line) => <p class="t-meta">{line()}</p>}</Show>
            <div>
                <Button variant="secondary" busy={trying()} onClick={() => void tryAgain()}>
                    {trying() ? 'Trying…' : 'Try again now'}
                </Button>
            </div>
            <p class="t-meta" role="status">
                {stillWaiting() ? STILL_WAITING[stillWaiting()!] : 'Sends them now, without waiting for the next try.'}
            </p>
        </Modal>
    )
}
