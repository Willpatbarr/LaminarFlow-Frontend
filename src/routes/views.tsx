import { useLocation, useNavigate, useParams } from '@solidjs/router'
import { createEffect, createSignal, For, onSettled, Show } from 'solid-js'

import { Button } from '@/components/ui/Button'
import { Icon } from '@/components/ui/icons/Icon'
import { ListBar, ListBars, MetaChip } from '@/components/ui/ListBar'
import { Modal } from '@/components/ui/Modal'
import { PageLayout } from '@/components/ui/PageLayout'
import { can, session } from '@/features/auth'
import { ensureMembers, memberName } from '@/features/members/members'
import { RelativeTime } from '@/features/tickets/components/RelativeTime'
import { viewUrl } from '@/features/tickets/savedViews/savedView'
import { scopeOf } from '@/features/context/pick'
import { ALL_TEAMS } from '@/features/context/rules'
import { askForSavedView, canEditSavedView, deleteSavedView, isLoading, savedViewById, sync, type SavedView } from '@/sync'

import { viewer } from './viewer'
import './views.css'
import { usePageTitle } from './pageTitle'

const busy = () => session.status === 'unknown' || isLoading()

// /views: the saved views of the team in view (the address's, else the pick: LFW-3), or of
// every team under All teams, to open or delete. The same views are in the sidebar; this
// is where a view that is no longer wanted goes. The team is chosen in the sidebar.
export function ViewsPage() {
    usePageTitle(() => 'Views')
    const location = useLocation()
    const [deleting, setDeleting] = createSignal<SavedView | null>(null)
    const scope = () => scopeOf(location.pathname, location.search)
    const teamName = (id: string) => sync.teams.find((team) => team.id === id)?.name ?? ''
    // Under All teams, by team and then by name, so a team's views sit together.
    const views = () =>
        sync.savedViews
            .filter((view) => scope().team === ALL_TEAMS || scope().team === null || view.team_id === scope().team)
            .toSorted(
                (a, b) =>
                    (scope().team === ALL_TEAMS ? teamName(a.team_id).localeCompare(teamName(b.team_id)) : 0) ||
                    a.name.localeCompare(b.name) ||
                    a.id.localeCompare(b.id),
            )
    onSettled(() => void ensureMembers())
    // A team's own view has no owner: any member may edit it.
    const ownerName = (view: SavedView) =>
        view.owner_account_id === null
            ? 'Team'
            : view.owner_account_id === viewer().accountId
              ? 'You'
              : (memberName(view.owner_account_id) ?? '—')

    return (
        <Show when={session.status !== 'unknown'}>
            <PageLayout title={<h1 class="t-screen-title">Views</h1>}>
            <section aria-busy={busy() ? 'true' : undefined}>
                <Show
                    when={views().length > 0}
                    fallback={
                        <div class="views-empty">
                            <h2 class="t-section">No saved views yet</h2>
                            <p class="t-body">
                                A saved view keeps a ticket list or board exactly as you set it up (filters, grouping,
                                sorting and columns) under a name, so you can come back to it in one click. Keep it
                                private, or share it with the team.
                            </p>
                            <p class="t-body">
                                To make one, open the ticket list or a board, set it up, then choose “Save view”.
                            </p>
                            <a class="button button--secondary views-empty__link" href="/tickets">
                                Go to tickets
                            </a>
                        </div>
                    }
                >
                    <ListBars label="All views">
                        <For each={views()} keyed={(view) => view.id}>
                            {(view) => (
                                <ListBar
                                    href={`/views/${view().id}`}
                                    title={view().name}
                                    subtitle={`${view().layout === 'board' ? 'Board' : 'List'}${teamName(view().team_id) ? ` · ${teamName(view().team_id)}` : ''}`}
                                    meta={
                                        <>
                                            <MetaChip>
                                                <span class="visually-hidden">Visibility: </span>
                                                <Show when={!view().is_shared}>
                                                    <Icon name="key" size={12} />
                                                </Show>
                                                {view().is_shared ? 'Team' : 'Private'}
                                            </MetaChip>
                                            <MetaChip>
                                                <span class="visually-hidden">Owner: </span>
                                                {ownerName(view())}
                                            </MetaChip>
                                            <MetaChip>
                                                <span class="visually-hidden">Updated: </span>
                                                <Show when={view().updated_at} fallback="—">
                                                    {(at) => <RelativeTime at={at()} />}
                                                </Show>
                                            </MetaChip>
                                        </>
                                    }
                                    actions={
                                        <Show when={can('ticket:write') && canEditSavedView(view(), viewer().accountId)}>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                aria-label={`Delete ${view().name}${teamName(view().team_id) ? ` (${teamName(view().team_id)})` : ''}`}
                                                onClick={() => setDeleting(view())}
                                            >
                                                Delete
                                            </Button>
                                        </Show>
                                    }
                                />
                            )}
                        </For>
                    </ListBars>
                </Show>
                <Show when={deleting()} keyed>
                    {(view) => (
                        <Modal
                            title={`Delete “${view.name}”?`}
                            consequence={
                                view.is_shared
                                    ? 'It disappears from everyone’s sidebar. No tickets are touched.'
                                    : 'No tickets are touched.'
                            }
                            confirm="Delete view"
                            destructive
                            onConfirm={() => {
                                setDeleting(null)
                                void deleteSavedView(view.id)
                            }}
                            onCancel={() => setDeleting(null)}
                        />
                    )}
                </Show>
            </section>
            </PageLayout>
        </Show>
    )
}

// /views/:id: opening a saved view is going to the list or board with the setup
// it saved in the address (viewUrl), its team or project included (LFW-3): the address
// then makes that the pick. Nothing is shown of its own.
// The server is asked first: nothing announces that somebody else deleted a view, so
// this device's copy may be of one that is gone (LFW-71). The copy is what opens when
// the server cannot say. With no copy either, the first list of views decides: until it
// is in, the page is still loading, not "not found" (LFW-104).
export function ViewPage() {
    usePageTitle(() => 'Views')
    const params = useParams<{ id: string }>()
    const navigate = useNavigate()
    const [answer, setAnswer] = createSignal<{ id: string; view: SavedView | null | undefined } | null>(null)
    const asking = () => busy() || answer()?.id !== params.id
    const view = () => {
        const said = answer()?.view
        return asking() || said === null ? undefined : (savedViewById(params.id) ?? said)
    }
    const listing = () => !sync.hydrated && sync.hydration !== 'failed'
    const loading = () => asking() || (answer()?.view === undefined && !view() && listing())

    createEffect(
        () => (busy() ? null : params.id),
        (id) => {
            if (!id) return
            let current = true
            void askForSavedView(id).then((found) => {
                if (current) setAnswer({ id, view: found })
            })
            return () => {
                current = false
            }
        },
    )

    createEffect(
        () => {
            const found = view()
            return found ? viewUrl(found) : null
        },
        (url) => {
            if (url) navigate(url, { replace: true })
        },
    )

    return (
        <Show when={session.status !== 'unknown'}>
          <PageLayout>
            <section aria-busy={loading() ? 'true' : undefined}>
                <Show
                    when={!loading() && !view()}
                    fallback={
                        <p class="visually-hidden" role="status">
                            Opening view…
                        </p>
                    }
                >
                    <h1 class="t-screen-title">View not found</h1>
                    <p class="t-body">
                        This account has no such saved view; it may have been deleted, or it is someone else’s private
                        view. <a href="/views">Back to views</a>
                    </p>
                </Show>
            </section>
          </PageLayout>
        </Show>
    )
}
