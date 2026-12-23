import { useLocation, useNavigate } from '@solidjs/router'
import { createEffect, onSettled, Show, untrack } from 'solid-js'

import { session } from '@/features/auth'
import { Dashboard } from '@/features/dashboard/components/Dashboard'
import { FirstRunSetup } from '@/features/tickets/components/FirstRunSetup'
import { TicketList } from '@/features/tickets/components/TicketList'

import { viewer } from './viewer'
import { usePageTitle } from './pageTitle'

// Wiring only: choose which feature components this URL shows, and lay them
// out. Logic that grows here belongs in the feature instead.
//
// While the session is `unknown` the layout renders its children (see
// AppLayout), so each page says for itself that it is waiting: the list draws
// its own placeholder rather than the layout guessing which page this is.

/** `/`: the dashboard, the first page (LFW-2). The ticket list was here before it, and
 *  its view lives in the query string: an old link to `/?…` lands on `/tickets?…` with
 *  everything it carried. The dashboard itself has no query of its own. */
export function HomePage() {
    const location = useLocation()
    const navigate = useNavigate()
    const old = () => location.search !== '' && location.search !== '?'
    createEffect(
        () => (old() ? `/tickets${location.search}${location.hash}` : null),
        (to) => {
            if (to) navigate(to, { replace: true })
        },
    )
    usePageTitle(() => (old() ? 'Tickets' : 'Dashboard'))
    return (
        <Show when={!old()}>
            <Dashboard
                accountId={session.me?.account_id ?? ''}
                loading={session.status === 'unknown'}
                setup={() => <FirstRunSetup viewer={viewer()} />}
            />
        </Show>
    )
}

/** `/tickets`: the ticket list. */
export function TicketsPage() {
    usePageTitle(() => 'Tickets')
    // Read once, on arrival: the list may rewrite the address (its team) at once (LFW-127).
    const location = useLocation<{ focusHeading?: boolean } | undefined>()
    const focusHeading = untrack(() => location.state?.focusHeading === true)
    // And taken off the history entry, so Back or Forward to it later does not move the focus again.
    onSettled(() => {
        const held = window.history.state as Record<string, unknown> | null
        if (!focusHeading || !held || !('focusHeading' in held)) return
        const { focusHeading: _done, ...rest } = held
        window.history.replaceState(rest, '')
    })
    return <TicketList viewer={viewer()} loading={session.status === 'unknown'} focusHeading={focusHeading} />
}
