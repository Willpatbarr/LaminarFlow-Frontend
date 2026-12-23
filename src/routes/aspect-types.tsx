import { useNavigate, useParams } from '@solidjs/router'
import { createSignal, Show } from 'solid-js'

import { AspectTypeEditor } from '@/features/aspects/components/AspectTypeEditor'
import { AspectTypeList } from '@/features/aspects/components/AspectTypeList'
import { PageLayout } from '@/components/ui/PageLayout'
import { session } from '@/features/auth'
import { isLoading, sync } from '@/sync'
import { usePageTitle } from './pageTitle'
import { Icon } from '@/components/ui/icons/Icon'

// /teams/:teamId/aspect-types and /teams/:teamId/aspect-types/:id (LAM-98). Which
// teams exist comes from the local store; the aspect types themselves are asked
// of the server, since they are not a sync entity.
function useTeam() {
    const params = useParams<{ teamId: string; id?: string }>()
    const team = () => sync.teams.find((candidate) => candidate.id === params.teamId)
    const busy = () => session.status === 'unknown' || isLoading()
    // The type the server said it does not have: only the editor asks, so it says.
    const [missingId, setMissingId] = createSignal<string | null>(null)
    usePageTitle(() => {
        if (!team()) return busy() ? undefined : 'Team not found'
        if (params.id && missingId() === params.id) return 'Aspect type not found'
        return `${params.id ? 'Edit aspect type' : 'Aspect types'} · ${team()!.name}`
    })
    return { params, team, busy, setMissingId }
}

function NoTeam() {
    return (
        <>
            <h1 class="t-screen-title">Team not found</h1>
            <p class="t-body">
                This account has no such team. <a href="/tickets">Back to tickets</a>
            </p>
        </>
    )
}

export function AspectTypesPage() {
    const { team, busy } = useTeam()
    const navigate = useNavigate()
    // The title block is the header's left end and Import (from the list) its right,
    // like Epics and Milestones, so the heading has room below the back link.
    return (
        <PageLayout
            title={
                <div class="aspect-types__head">
                    <Show when={team()}>
                        {(found) => (
                            <>
                                <p class="t-body">
                                    <a class="icon-text" href={`/teams/${found().id}/settings`} aria-label="← Team settings">
                                        <Icon name="chevron-left" size={16} />
                                        Team settings
                                    </a>
                                </p>
                                <h1 class="t-screen-title">Aspect types</h1>
                                <p class="t-meta">
                                    The labeled fields a document of that type has. Starter types are yours to rename, change or delete.
                                </p>
                            </>
                        )}
                    </Show>
                </div>
            }
        >
            <section aria-busy={busy() ? 'true' : undefined}>
                <Show when={!busy()} fallback={<p class="visually-hidden" role="status">Loading aspect types…</p>}>
                    <Show when={team()} fallback={<NoTeam />}>
                        {(found) => (
                            <AspectTypeList
                                teamId={found().id}
                                onOpen={(id) => navigate(`/teams/${found().id}/aspect-types/${id}`)}
                            />
                        )}
                    </Show>
                </Show>
            </section>
        </PageLayout>
    )
}

export function AspectTypePage() {
    const { params, team, busy, setMissingId } = useTeam()
    const navigate = useNavigate()
    return (
        <PageLayout>
        <section aria-busy={busy() ? 'true' : undefined}>
            <Show when={!busy()} fallback={<p class="visually-hidden" role="status">Loading aspect type…</p>}>
                <Show when={team()} fallback={<NoTeam />}>
                    {(found) => (
                        <>
                            <p class="t-body">
                                <a class="icon-text" href={`/teams/${found().id}/aspect-types`} aria-label="← Aspect types">
                                    <Icon name="chevron-left" size={16} />
                                    Aspect types
                                </a>
                            </p>
                            <h1 class="t-screen-title">Edit aspect type</h1>
                            <AspectTypeEditor
                                typeId={params.id!}
                                onMissing={setMissingId}
                                onDeleted={() => navigate(`/teams/${found().id}/aspect-types`)}
                            />
                        </>
                    )}
                </Show>
            </Show>
        </section>
        </PageLayout>
    )
}
